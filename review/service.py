"""Local review service. Identity is supplied by the trusted HTTP adapter."""
import json, sqlite3, uuid
from dataclasses import asdict
from datetime import datetime, timezone, date
from pathlib import Path
from .store import Store, decode_issue
from .workflow import Issue, Point, Status
from .live import SCHEMA as LIVE_SCHEMA

SCHEMA='''
CREATE TABLE IF NOT EXISTS documents(id TEXT PRIMARY KEY,title TEXT NOT NULL,owner TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS revisions(id TEXT PRIMARY KEY,doc TEXT NOT NULL,author TEXT NOT NULL,original TEXT NOT NULL,manifest TEXT NOT NULL,created TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS document_projects(doc TEXT PRIMARY KEY,project TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS members(doc TEXT NOT NULL,actor TEXT NOT NULL,PRIMARY KEY(doc,actor));
CREATE TABLE IF NOT EXISTS details(issue TEXT PRIMARY KEY,priority TEXT NOT NULL,due TEXT,shape TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS comments(id TEXT PRIMARY KEY,issue TEXT NOT NULL,actor TEXT NOT NULL,text TEXT NOT NULL,created TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS attachments(id TEXT PRIMARY KEY,issue TEXT NOT NULL,actor TEXT NOT NULL,name TEXT NOT NULL,path TEXT NOT NULL,created TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS activity(id TEXT PRIMARY KEY,issue TEXT NOT NULL,actor TEXT NOT NULL,kind TEXT NOT NULL,ref TEXT NOT NULL,created TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS seen(actor TEXT NOT NULL,event_key TEXT NOT NULL,PRIMARY KEY(actor,event_key));
CREATE INDEX IF NOT EXISTS members_actor_doc ON members(actor,doc);
CREATE INDEX IF NOT EXISTS revisions_author ON revisions(author);
CREATE INDEX IF NOT EXISTS attachments_actor ON attachments(actor);
CREATE INDEX IF NOT EXISTS revisions_doc_created ON revisions(doc,created);
CREATE INDEX IF NOT EXISTS issues_doc ON issues(json_extract(body,'$.document_id'));
CREATE INDEX IF NOT EXISTS issues_assignee_status ON issues(json_extract(body,'$.assignee'),json_extract(body,'$.status'));
CREATE INDEX IF NOT EXISTS issues_reviewer_status ON issues(json_extract(body,'$.reviewer'),json_extract(body,'$.status'));
CREATE INDEX IF NOT EXISTS comments_issue_created ON comments(issue,created);
CREATE INDEX IF NOT EXISTS attachments_issue_created ON attachments(issue,created);
CREATE INDEX IF NOT EXISTS activity_issue_created ON activity(issue,created);
CREATE INDEX IF NOT EXISTS outbox_recipient ON outbox(recipient);
CREATE INDEX IF NOT EXISTS outbox_pending ON outbox(delivered);
'''
def now(): return datetime.now(timezone.utc).isoformat()
def uid(): return uuid.uuid4().hex

def geometry(value):
    if not isinstance(value,dict) or value.get('kind') not in {'pin','arrow','rect','ellipse','cloud','pen','highlight','text'}: raise ValueError('Invalid markup type')
    pts=value.get('points'); kind=value['kind']
    if not isinstance(pts,list) or not 1<=len(pts)<=2048: raise ValueError('Invalid points')
    if kind in {'pin','text'} and len(pts)!=1 or kind in {'arrow','rect','ellipse','cloud','highlight'} and len(pts)!=2 or kind=='pen' and len(pts)<2: raise ValueError('Wrong point count')
    try:return {'kind':kind,'points':[asdict(Point(float(p['x']),float(p['y']))) for p in pts]}
    except (TypeError,KeyError,OverflowError):raise ValueError('Invalid coordinates') from None

class ReviewService(Store):
    def __init__(self,path,initialize=True):
        super().__init__(path,initialize);
        if initialize:
            self.db.execute('PRAGMA journal_mode=WAL')
            self.db.executescript(SCHEMA+LIVE_SCHEMA)
        self.db.row_factory=sqlite3.Row
    def require_member(self,doc,actor):
        if not self.db.execute('SELECT 1 FROM members WHERE doc=? AND actor=?',(doc,actor)).fetchone(): raise PermissionError('Document access denied')
        if getattr(actor,'projects',None) is not None:
            row=self.db.execute('SELECT project FROM document_projects WHERE doc=?',(doc,)).fetchone()
            if not row or row[0] not in actor.projects:raise PermissionError('ERP project access denied')
    def document(self,doc,actor):
        self.require_member(doc,actor)
        return dict(self.db.execute('SELECT * FROM documents WHERE id=?',(doc,)).fetchone())
    def documents(self,actor):
        rows=self.db.execute('SELECT d.*,p.project FROM documents d JOIN members m ON m.doc=d.id LEFT JOIN document_projects p ON p.doc=d.id WHERE m.actor=? ORDER BY d.title,d.id',(actor,))
        projects=getattr(actor,'projects',None)
        return [{k:r[k] for k in ('id','title','owner')} for r in rows if projects is None or r['project'] in projects]
    def new_document(self,doc,title,actor,members):
        if not title.strip() or len(title)>240: raise ValueError('Invalid title')
        try:
            self.db.execute('BEGIN IMMEDIATE');self.db.execute('INSERT INTO documents VALUES (?,?,?)',(doc,title,actor))
            self.db.executemany('INSERT INTO members VALUES (?,?)',[(doc,a) for a in set(members)|{actor}]);self.db.commit()
        except BaseException:self.db.rollback();raise
    def publish_document(self,doc,title,actor,members,rev,original,manifest,project=None):
        try:
            self.db.execute('BEGIN IMMEDIATE');self.db.execute('INSERT INTO documents VALUES (?,?,?)',(doc,title,actor))
            self.db.executemany('INSERT INTO members VALUES (?,?)',[(doc,a) for a in set(members)|{actor}]);
            if project:self.db.execute('INSERT INTO document_projects VALUES (?,?)',(doc,project))
            self.add_revision(doc,rev,actor,original,manifest);self.db.commit()
        except BaseException:self.db.rollback();raise
    def add_revision(self,doc,rev,actor,original,manifest):
        self.require_member(doc,actor)
        self.db.execute('INSERT INTO revisions VALUES (?,?,?,?,?,?)',(rev,doc,actor,str(original),str(manifest),now()))
    def revision(self,rev,actor):
        row=self.db.execute('SELECT * FROM revisions WHERE id=?',(rev,)).fetchone()
        if row is None: raise KeyError(rev)
        self.require_member(row['doc'],actor);return dict(row)
    def revisions(self,doc,actor):
        self.require_member(doc,actor)
        return [dict(r) for r in self.db.execute('SELECT id,doc,author,created FROM revisions WHERE doc=? ORDER BY created DESC',(doc,))]
    def issue_view(self,issue,actor):
        i=self.get(issue);self.require_member(i.document_id,actor)
        d=self.db.execute('SELECT * FROM details WHERE issue=?',(issue,)).fetchone()
        result=asdict(i);result.update(priority=d['priority'],due=d['due'],shape=json.loads(d['shape']))
        result['comments']=[dict(r) for r in self.db.execute('SELECT id,actor,text,created FROM comments WHERE issue=? ORDER BY created',(issue,))]
        result['attachments']=[dict(r) for r in self.db.execute('SELECT id,actor,name,created FROM attachments WHERE issue=? ORDER BY created',(issue,))]
        result['history']=[json.loads(r[0]) for r in self.db.execute('SELECT body FROM review_events WHERE issue_id=? ORDER BY version',(issue,))]
        result['activity']=[dict(r) for r in self.db.execute('SELECT actor,kind,ref,created FROM activity WHERE issue=? ORDER BY created',(issue,))]
        return result
    def issues(self,doc,actor,*,in_transaction=False):
        """Load a consistent document snapshot in a fixed number of indexed queries."""
        if not in_transaction:self.db.execute('BEGIN')
        try:
            self.require_member(doc,actor)
            result={}
            for r in self.db.execute("SELECT i.id,i.body,d.priority,d.due,d.shape FROM issues i JOIN details d ON d.issue=i.id WHERE json_extract(i.body,'$.document_id')=?",(doc,)):
                item=json.loads(r['body']);item.update(priority=r['priority'],due=r['due'],shape=json.loads(r['shape']),comments=[],attachments=[],history=[],activity=[]);result[r['id']]=item
            queries=(
                ('comments','SELECT t.issue,t.id,t.actor,t.text,t.created FROM comments t'),
                ('attachments','SELECT t.issue,t.id,t.actor,t.name,t.created FROM attachments t'),
                ('activity','SELECT t.issue,t.actor,t.kind,t.ref,t.created FROM activity t'),
            )
            for name,query in queries:
                for row in self.db.execute(query+" JOIN issues i ON i.id=t.issue WHERE json_extract(i.body,'$.document_id')=? ORDER BY t.created,t.rowid",(doc,)):
                    item=dict(row);key=item.pop('issue');result[key][name].append(item)
            for row in self.db.execute("SELECT t.issue_id,t.body FROM review_events t JOIN issues i ON i.id=t.issue_id WHERE json_extract(i.body,'$.document_id')=? ORDER BY t.issue_id,t.version",(doc,)):
                result[row['issue_id']]['history'].append(json.loads(row['body']))
            if not in_transaction:self.db.commit()
            return list(result.values())
        except BaseException:
            if not in_transaction:self.db.rollback()
            raise
    def workspace(self,doc,actor,revision=None):
        """One consistent snapshot and exact revision manifest for deep links."""
        self.db.execute('BEGIN')
        try:
            self.require_member(doc,actor)
            revisions=self.revisions(doc,actor)
            selected=next((r for r in revisions if r['id']==revision),None) if revision else next(iter(revisions),None)
            if not selected:raise KeyError('Revision not found')
            manifest=json.loads(Path(self.revision(selected['id'],actor)['manifest']).read_text())
            head=self.db.execute('SELECT COALESCE(MAX(seq),0) FROM live_events WHERE doc=?',(doc,)).fetchone()[0]
            return {'members':[r[0] for r in self.db.execute('SELECT actor FROM members WHERE doc=?',(doc,))], 'revisions':revisions,'issues':self.issues(doc,actor,in_transaction=True),'revision':selected['id'],'manifest':manifest,'seq':head}
        finally:self.db.rollback()
    def issue_delta(self,doc,actor,refs):
        """Fetch only affected issues; enforce membership and document boundary."""
        self.db.execute('BEGIN')
        try:
            self.require_member(doc,actor)
            result=[]
            for ref in dict.fromkeys(refs):
                i=self.get(ref)
                if i.document_id!=doc:raise PermissionError('Issue outside document')
                result.append(self.issue_view(ref,actor))
            return result
        finally:self.db.rollback()
    def my_work(self,actor):
        """Cross-drawing actionable queue, with authorization before returning results."""
        reviewer=actor.profile['role']=='reviewer'
        role='reviewer' if reviewer else 'assignee'
        statuses="('pending_approval')" if reviewer else "('open','in_progress','revision_requested')"
        sql=f"""SELECT i.body,d.priority,d.due,doc.title,p.project FROM issues i JOIN details d ON d.issue=i.id JOIN documents doc ON doc.id=json_extract(i.body,'$.document_id') JOIN members m ON m.doc=doc.id AND m.actor=? LEFT JOIN document_projects p ON p.doc=doc.id WHERE json_extract(i.body,'$.{role}')=? AND json_extract(i.body,'$.status') IN {statuses} ORDER BY CASE d.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, d.due IS NULL,d.due,i.id"""
        result=[];projects=getattr(actor,'projects',None)
        for r in self.db.execute(sql,(actor,actor)):
            if projects is not None and r['project'] not in projects:continue
            i=json.loads(r['body']);result.append({k:i[k] for k in ('id','document_id','revision_id','page','instruction','status','assignee','reviewer','version')}|{'priority':r['priority'],'due':r['due'],'title':r['title']})
        return result
    def assign(self,doc,revision,page,actor,assignee,instruction,shape,priority,due):
        if self.document(doc,actor)['owner']!=actor: raise PermissionError('Only document reviewer can assign')
        self.require_member(doc,assignee);
        if getattr(actor,'projects',None) is not None:
            project=self.db.execute('SELECT project FROM document_projects WHERE doc=?',(doc,)).fetchone()[0]
            if assignee not in actor.projects[project]:raise PermissionError('Assignee lacks ERP project access')
        r=self.revision(revision,actor)
        if r['doc']!=doc: raise ValueError('Revision belongs to another document')
        m=json.loads(Path(r['manifest']).read_text())
        if type(page) is not int or not any(p['page']==page for p in m['pages']):raise ValueError('Invalid page')
        if not isinstance(instruction,str) or not instruction.strip() or len(instruction)>4000: raise ValueError('Invalid instruction')
        if priority not in {'low','normal','high','urgent'}:raise ValueError('Invalid priority')
        if due is not None:date.fromisoformat(due)
        shape=geometry(shape); i=Issue(uid(),doc,revision,page,Point(**shape['points'][0]),instruction.strip(),assignee,str(actor))
        # All assignment records and notification created in one transaction.
        try:
            self.db.execute('BEGIN IMMEDIATE')
            self.db.execute('INSERT INTO issues VALUES (?,?,?)',(i.id,0,json.dumps(asdict(i))))
            self.db.execute('INSERT INTO details VALUES (?,?,?,?)',(i.id,priority,due,json.dumps(shape)))
            payload=json.dumps({'issue_id':i.id,'version':0,'actor':actor,'after':'open','recipient':assignee,'at':now()})
            self.db.execute('INSERT INTO review_events VALUES (?,?,?)',(i.id,0,payload))
            self.db.execute('INSERT INTO outbox(event_key,recipient,body) VALUES (?,?,?)',(i.id+':0',assignee,payload));self.db.commit()
        except BaseException:self.db.rollback();raise
        return self.issue_view(i.id,actor)
    def edit(self,issue,actor,version,instruction,shape,priority,due):
        from dataclasses import replace
        from .workflow import Conflict
        if type(version) is not int or version<0:raise ValueError('Invalid version')
        if not isinstance(instruction,str) or not instruction.strip() or len(instruction)>4000:raise ValueError('Invalid instruction')
        if priority not in {'low','normal','high','urgent'}:raise ValueError('Invalid priority')
        if due is not None:date.fromisoformat(due)
        shape=geometry(shape)
        try:
            self.db.execute('BEGIN IMMEDIATE');i=self.get(issue);self.require_member(i.document_id,actor)
            if i.reviewer!=actor:raise PermissionError('Only assigned reviewer may edit')
            if i.version!=version:raise Conflict('Stale issue version')
            if i.status!=Status.OPEN:raise ValueError('Only open corrections may be edited; use a revision request after work begins')
            changed=replace(i,instruction=instruction.strip(),anchor=Point(**shape['points'][0]),version=version+1)
            previous=dict(self.db.execute('SELECT priority,due,shape FROM details WHERE issue=?',(issue,)).fetchone());previous['shape']=json.loads(previous['shape'])
            payload=json.dumps({'issue_id':issue,'version':changed.version,'actor':str(actor),'before':i.status,'after':i.status,'recipient':i.assignee,'kind':'markup_edited','at':now(),'previous':{'instruction':i.instruction,**previous},'updated':{'instruction':changed.instruction,'shape':shape,'priority':priority,'due':due}})
            if self.db.execute('UPDATE issues SET version=?,body=? WHERE id=? AND version=?',(changed.version,json.dumps(asdict(changed)),issue,version)).rowcount!=1:raise Conflict('Stale issue version')
            self.db.execute('UPDATE details SET priority=?,due=?,shape=? WHERE issue=?',(priority,due,json.dumps(shape),issue))
            self.db.execute('INSERT INTO review_events VALUES (?,?,?)',(issue,changed.version,payload))
            self.db.execute('INSERT INTO outbox(event_key,recipient,body) VALUES (?,?,?)',(f'{issue}:{changed.version}',i.assignee,payload));self.db.commit()
        except BaseException:self.db.rollback();raise
        return self.issue_view(issue,actor)
    def advance(self,issue,actor,version,target,evidence=None,reason=None,attachment=None):
        i=self.get(issue);self.require_member(i.document_id,actor)
        if type(version) is not int or version<0:raise ValueError('Invalid version')
        if target==Status.PENDING and evidence:
            r=self.revision(evidence,actor)
            if r['doc']!=i.document_id or r['author']!=actor or evidence==i.evidence_revision:raise ValueError('Use a new corrected revision uploaded by assignee')
            manifest=json.loads(Path(r['manifest']).read_text());original=self.revision(i.revision_id,actor)
            if manifest['source_sha256']==json.loads(Path(original['manifest']).read_text())['source_sha256']:raise ValueError('Corrected PDF is identical to original')
            if i.evidence_revision and manifest['source_sha256']==json.loads(Path(self.revision(i.evidence_revision,actor)['manifest']).read_text())['source_sha256']:raise ValueError('Corrected PDF is identical to previous submission')
        if target==Status.PENDING and attachment:
            r=self.db.execute('SELECT * FROM attachments WHERE id=? AND issue=? AND actor=?',(attachment,issue,actor)).fetchone()
            if not r or attachment==i.evidence_attachment:raise ValueError('Use new supporting evidence uploaded by the assignee')
        if reason is not None and (not isinstance(reason,str) or len(reason)>4000):raise ValueError('Invalid reason')
        self.change(issue,actor,version,Status(target),evidence_revision=evidence,rejection_reason=reason,evidence_attachment=attachment)
        return self.issue_view(issue,actor)
    def comment(self,issue,actor,text):
        i=self.get(issue);self.require_member(i.document_id,actor)
        if not isinstance(text,str) or not text.strip() or len(text)>4000:raise ValueError('Invalid comment')
        id=uid();stamp=now()
        try:
            self.db.execute('BEGIN IMMEDIATE');self.db.execute('INSERT INTO comments VALUES (?,?,?,?,?)',(id,issue,actor,text.strip(),stamp));self.db.execute('INSERT INTO activity VALUES (?,?,?,?,?,?)',(uid(),issue,actor,'comment',id,stamp));self.db.commit()
        except BaseException:self.db.rollback();raise
        return self.issue_view(issue,actor)
    def add_attachment(self,id,issue,actor,name,path):
        self.issue_view(issue,actor);stamp=now()
        try:
            self.db.execute('BEGIN IMMEDIATE');self.db.execute('INSERT INTO attachments VALUES (?,?,?,?,?,?)',(id,issue,actor,name,str(path),stamp));self.db.execute('INSERT INTO activity VALUES (?,?,?,?,?,?)',(uid(),issue,actor,'attachment',id,stamp));self.db.commit()
        except BaseException:self.db.rollback();raise
    def notifications(self,actor):
        rows=self.db.execute('SELECT o.event_key,o.body,s.event_key IS NOT NULL AS seen FROM outbox o LEFT JOIN seen s ON s.event_key=o.event_key AND s.actor=o.recipient WHERE o.recipient=? ORDER BY o.rowid DESC LIMIT 100',(actor,))
        result=[]
        for r in rows:
            event=json.loads(r[1])
            try:self.require_member(self.get(event['issue_id']).document_id,actor)
            except (PermissionError,KeyError):continue
            result.append(dict(key=r[0],seen=bool(r[2]),**event))
        return result
    def read_notification(self,actor,key):
        self.db.execute('INSERT OR IGNORE INTO seen SELECT recipient,event_key FROM outbox WHERE recipient=? AND event_key=?',(actor,key))
