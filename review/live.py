"""Durable change journal and single-process, ephemeral collaboration presence."""
import asyncio, json, math, time, uuid
from pathlib import Path
from starlette.websockets import WebSocketDisconnect
from starlette.concurrency import run_in_threadpool
from urllib.parse import urlsplit

SCHEMA='''
CREATE TABLE IF NOT EXISTS live_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,doc TEXT NOT NULL,kind TEXT NOT NULL,ref TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS live_doc_seq ON live_events(doc,seq);
CREATE TABLE IF NOT EXISTS review_reactions(
    revision TEXT NOT NULL REFERENCES revisions(id),target TEXT NOT NULL,actor TEXT NOT NULL,
    version INTEGER NOT NULL CHECK(version>0),emoji TEXT NOT NULL,created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY(revision,target,actor,version));
CREATE TRIGGER IF NOT EXISTS live_reaction AFTER INSERT ON review_reactions BEGIN
    INSERT INTO live_events(doc,kind,ref) SELECT doc,'reaction',id FROM revisions WHERE id=NEW.revision;
END;
CREATE TRIGGER IF NOT EXISTS live_issue_insert AFTER INSERT ON issues BEGIN INSERT INTO live_events(doc,kind,ref) VALUES(json_extract(NEW.body,'$.document_id'),'issue',NEW.id); END;
CREATE TRIGGER IF NOT EXISTS live_issue_update AFTER UPDATE ON issues BEGIN INSERT INTO live_events(doc,kind,ref) VALUES(json_extract(NEW.body,'$.document_id'),'issue',NEW.id); END;
CREATE TRIGGER IF NOT EXISTS live_comment AFTER INSERT ON comments BEGIN INSERT INTO live_events(doc,kind,ref) SELECT json_extract(body,'$.document_id'),'comment',NEW.issue FROM issues WHERE id=NEW.issue; END;
CREATE TRIGGER IF NOT EXISTS live_attachment AFTER INSERT ON attachments BEGIN INSERT INTO live_events(doc,kind,ref) SELECT json_extract(body,'$.document_id'),'attachment',NEW.issue FROM issues WHERE id=NEW.issue; END;
CREATE TRIGGER IF NOT EXISTS live_revision AFTER INSERT ON revisions BEGIN INSERT INTO live_events(doc,kind,ref) VALUES(NEW.doc,'revision',NEW.id); END;
'''
def changes(s,doc,actor,after):
    s.db.execute('BEGIN')
    try:
        s.require_member(doc,actor)
        head=s.db.execute('SELECT COALESCE(MAX(seq),0) FROM live_events WHERE doc=?',(doc,)).fetchone()[0]
        if after is None or after>head:return {'type':'snapshot','seq':head}
        rows=[dict(r) for r in s.db.execute('SELECT seq,kind,ref FROM live_events WHERE doc=? AND seq>? AND seq<=? ORDER BY seq LIMIT 101',(doc,after,head))]
        if len(rows)>100:return {'type':'snapshot','seq':head}
        return {'type':'changes','seq':rows[-1]['seq'] if rows else after,'events':rows}
    finally:s.db.rollback()

def sketch(value):
    if not isinstance(value,dict):return None
    kind=value.get('kind');xy=value.get('xy');layer=value.get('layer');tick=value.get('tick')
    if not isinstance(kind,str) or not kind.isascii() or not kind.isalpha() or len(kind)>16:return None
    if not isinstance(xy,list) or not 2<=len(xy)<=96 or len(xy)%2:return None
    if any(type(n)!=int or not 0<=n<=10000 for n in xy):return None
    if layer!='base' or type(tick)!=int or not 0<=tick<2**53:return None
    out=dict(kind=kind,xy=xy,layer=layer,tick=tick)
    icon=value.get('icon')
    if kind=='pin' and len(xy)==2 and type(icon)==int and 0<=icon<3972:out['icon']=icon
    return out

def presence(data):
    if not isinstance(data,dict) or data.get('type')!='presence':raise ValueError('Bad presence')
    rev=data.get('revision');page=data.get('page');rotation=data.get('rotation',0)
    if not isinstance(rev,str) or len(rev)>128 or type(page) is not int or page<1 or type(rotation) is not int or rotation not in (0,90,180,270):raise ValueError('Bad page')
    out={'revision':rev,'page':page,'rotation':rotation}
    for key in ('x','y','cx','cy','zoom'):
        v=data.get(key)
        if type(v) not in (int,float) or not math.isfinite(v) or not (0<=v<=1 if key!='zoom' else .05<=v<=8):raise ValueError('Bad coordinates')
        out[key]=v
    return out

class LiveHub:
    def __init__(self,max_total=512,max_actor=8,max_room=128,send_timeout=5):
        self.rooms={};self.max_total=max_total;self.max_actor=max_actor;self.max_room=max_room;self.send_timeout=send_timeout
    def admit(self,doc,key,actor):
        # No await between check and reservation: one event-loop owns presence.
        total=sum(len(r) for r in self.rooms.values())
        count=sum(p['actor']==str(actor) for r in self.rooms.values() for p in r.values())
        if total>=self.max_total or count>=self.max_actor or len(self.rooms.get(doc,{}))>=self.max_room:return False
        self.rooms.setdefault(doc,{})[key]={'actor':str(actor),'name':actor.profile['name']}
        return True
    def release(self,doc,key):
        room=self.rooms.get(doc)
        if room is not None:
            room.pop(key,None)
            if not room:self.rooms.pop(doc,None)
    async def send(self,ws,data):
        await asyncio.wait_for(ws.send_json(data),timeout=self.send_timeout)
    def snapshot(self,doc):return [{'connection':key,**p} for key,p in self.rooms.get(doc,{}).items()]
    async def serve(self,ws,doc,resolve,with_store):
        origin=ws.headers.get('origin');host=ws.headers.get('host')
        if not origin or urlsplit(origin).netloc!=host or urlsplit(origin).scheme not in ('http','https'):
            await ws.close(code=1008);return
        try:
            actor=await run_in_threadpool(resolve,ws)
            await run_in_threadpool(with_store,lambda s:s.require_member(doc,actor))
            raw=ws.query_params.get('after');after=int(raw) if raw is not None else None
            if after is not None and after<0:raise ValueError('Bad cursor')
        except Exception:await ws.close(code=1008);return
        key=uuid.uuid4().hex
        if not self.admit(doc,key,actor):await ws.close(code=1013);return
        room=self.rooms[doc];last_check=0;last_presence=0;previous=None;validated_pages={}
        try:
            await ws.accept()
            await self.send(ws,{'type':'hello','connection':key})
            while True:
                now=time.monotonic()
                if now-last_check>=5:
                    actor=await run_in_threadpool(resolve,ws);last_check=now
                result=await run_in_threadpool(with_store,lambda s:changes(s,doc,actor,after))
                if result['type']=='snapshot' or result['events']:
                    await self.send(ws,result);after=result['seq']
                people=self.snapshot(doc)
                if people!=previous:await self.send(ws,{'type':'presence','people':people});previous=people
                try:
                    raw=await asyncio.wait_for(ws.receive_text(),timeout=.10)
                except asyncio.TimeoutError:continue
                if len(raw)>2048:await ws.close(code=1009);return
                if time.monotonic()-last_presence<.05:continue
                try:
                    message=json.loads(raw)
                    p=presence(message)
                    preview=sketch(message.get('sketch'))
                    if preview:p['sketch']=preview
                    if p['revision'] not in validated_pages:
                        revision=await run_in_threadpool(with_store,lambda s:s.revision(p['revision'],actor))
                        if revision['doc']!=doc:raise ValueError('Wrong document')
                        validated_pages.clear();validated_pages[p['revision']]={v['page'] for v in json.loads(Path(revision['manifest']).read_text())['pages']}
                    if p['page'] not in validated_pages[p['revision']]:raise ValueError('Wrong page')
                    room[key]={'actor':str(actor),'name':actor.profile['name'],**p};last_presence=time.monotonic()
                except (ValueError,KeyError,PermissionError):continue
        except WebSocketDisconnect:pass
        except Exception:
            try:await ws.close(code=1008)
            except RuntimeError:pass
        finally:
            self.release(doc,key)
