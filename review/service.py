"""Local review service. Identity is supplied by the trusted HTTP adapter."""
import json, sqlite3, uuid, unicodedata
from dataclasses import asdict
from datetime import datetime, timezone, date
from pathlib import Path
from .store import Store, decode_issue
from .workflow import Issue, Point, Status
from .markup import geometry, task_geometry, check_destination
from .live import SCHEMA as LIVE_SCHEMA
from . import sheet_reviews


def task_counts(page, extra_pages):
    pages = json.loads(extra_pages)
    if not pages:
        return {}
    counts = {str(page): 1}
    for number in pages:
        key = str(number or page)
        counts[key] = counts.get(key, 0) + 1
    return {'sheet_counts': counts}


SCHEMA='''
CREATE TABLE IF NOT EXISTS documents(id TEXT PRIMARY KEY,title TEXT NOT NULL,owner TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS deleted_documents(doc TEXT PRIMARY KEY,actor TEXT NOT NULL,deleted_at TEXT NOT NULL,version INTEGER NOT NULL);
CREATE VIEW IF NOT EXISTS active_documents AS SELECT d.* FROM documents d
    WHERE NOT EXISTS (SELECT 1 FROM deleted_documents x WHERE x.doc=d.id);
CREATE TABLE IF NOT EXISTS revisions(id TEXT PRIMARY KEY,doc TEXT NOT NULL,author TEXT NOT NULL,original TEXT NOT NULL,manifest TEXT NOT NULL,created TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS document_projects(doc TEXT PRIMARY KEY,project TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS members(doc TEXT NOT NULL,actor TEXT NOT NULL,PRIMARY KEY(doc,actor));
CREATE TABLE IF NOT EXISTS shared_markups(
    id TEXT PRIMARY KEY,document_id TEXT NOT NULL,revision_id TEXT NOT NULL,page INTEGER NOT NULL,
    author TEXT NOT NULL,instruction TEXT NOT NULL,shape TEXT NOT NULL,version INTEGER NOT NULL,changed TEXT NOT NULL,deleted_at TEXT);
CREATE INDEX IF NOT EXISTS shared_markups_doc ON shared_markups(document_id,revision_id);
CREATE TABLE IF NOT EXISTS shared_markup_history(
    markup TEXT NOT NULL,version INTEGER NOT NULL,changed TEXT NOT NULL,instruction TEXT NOT NULL,
    shape TEXT NOT NULL,deleted_at TEXT,PRIMARY KEY(markup,version));
CREATE TRIGGER IF NOT EXISTS shared_markup_record AFTER INSERT ON shared_markups BEGIN
    INSERT INTO shared_markup_history VALUES(NEW.id,NEW.version,NEW.changed,NEW.instruction,NEW.shape,NULL);
    INSERT INTO live_events(doc,kind,ref) VALUES(NEW.document_id,'markup',NEW.id);
END;
CREATE TRIGGER IF NOT EXISTS shared_markup_change AFTER UPDATE OF version ON shared_markups BEGIN
    INSERT INTO shared_markup_history VALUES(NEW.id,NEW.version,NEW.changed,NEW.instruction,NEW.shape,NEW.deleted_at);
    INSERT INTO live_events(doc,kind,ref) VALUES(NEW.document_id,'markup',NEW.id);
END;
CREATE TABLE IF NOT EXISTS details(issue TEXT PRIMARY KEY,priority TEXT NOT NULL,due TEXT,shape TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS correction_numbers(
    issue TEXT PRIMARY KEY REFERENCES issues(id),doc TEXT NOT NULL,
    correction_number INTEGER NOT NULL CHECK(correction_number>0),UNIQUE(doc,correction_number));
CREATE TRIGGER IF NOT EXISTS number_correction AFTER INSERT ON issues BEGIN
    INSERT INTO correction_numbers(issue,doc,correction_number)
    VALUES(NEW.id,json_extract(NEW.body,'$.document_id'),1+COALESCE(
        (SELECT MAX(correction_number) FROM correction_numbers WHERE doc=json_extract(NEW.body,'$.document_id')),0));
END;
-- Upgrade earlier local databases once, including withdrawn assignments.
INSERT INTO correction_numbers(issue,doc,correction_number)
    SELECT id,json_extract(body,'$.document_id'),
        ROW_NUMBER() OVER (PARTITION BY json_extract(body,'$.document_id') ORDER BY rowid)
    FROM issues WHERE NOT EXISTS (SELECT 1 FROM correction_numbers);
CREATE TABLE IF NOT EXISTS comment_refs(comment TEXT PRIMARY KEY,mentions TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS comments(id TEXT PRIMARY KEY,issue TEXT NOT NULL,actor TEXT NOT NULL,text TEXT NOT NULL,created TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS comment_changes(
    comment TEXT NOT NULL,version INTEGER NOT NULL,actor TEXT NOT NULL,changed_at TEXT NOT NULL,
    previous_text TEXT NOT NULL,previous_mentions TEXT NOT NULL,deleted INTEGER NOT NULL,PRIMARY KEY(comment,version));
CREATE VIEW IF NOT EXISTS visible_comments AS
    SELECT c.*,c.rowid AS position,COALESCE(h.version,0) AS version,h.changed_at AS edited_at
    FROM comments c LEFT JOIN comment_changes h ON h.comment=c.id
        AND h.version=(SELECT MAX(version) FROM comment_changes WHERE comment=c.id)
    WHERE COALESCE(h.deleted,0)=0;
CREATE TABLE IF NOT EXISTS attachments(id TEXT PRIMARY KEY,issue TEXT NOT NULL,actor TEXT NOT NULL,name TEXT NOT NULL,path TEXT NOT NULL,created TEXT NOT NULL);
CREATE VIEW IF NOT EXISTS visible_attachments AS
    SELECT a.*,a.rowid AS position FROM attachments a
    WHERE NOT EXISTS (SELECT 1 FROM comment_changes WHERE comment=a.id AND deleted=1)
       OR EXISTS (SELECT 1 FROM review_events e WHERE e.issue_id=a.issue
                  AND json_extract(e.body,'$.evidence_attachment')=a.id);
-- Reject a submission if its screenshot was withdrawn after the evidence check.
CREATE TRIGGER IF NOT EXISTS withdrawn_evidence BEFORE UPDATE OF body ON issues
WHEN json_extract(NEW.body,'$.evidence_attachment') IS NOT json_extract(OLD.body,'$.evidence_attachment')
    AND EXISTS (SELECT 1 FROM comment_changes WHERE comment=json_extract(NEW.body,'$.evidence_attachment') AND deleted=1)
BEGIN SELECT RAISE(IGNORE); END;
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

COMMENT_COLUMNS = """t.id,t.actor,t.text,t.created,t.version,t.edited_at,
    (SELECT a.id FROM attachments a WHERE a.id=t.id AND a.issue=t.issue AND a.actor=t.actor) AS screenshot,
    (SELECT mentions FROM comment_refs WHERE comment=t.id) AS mentions"""

def comment_json(row):
    result=dict(row)
    result['mentions']=json.loads(result['mentions'] or '[]')
    return result

def mention_ranges(text,mentions,people):
    # Browser selection offsets count UTF-16 code units, including surrogate pairs.
    offsets={0:0}
    length=0
    for index,char in enumerate(text):
        length+=2 if ord(char)>65535 else 1
        offsets[length]=index+1
    names={p['id']:p['name'].strip() for p in people}
    def word(char):return char=='_' or unicodedata.category(char)[0] in 'LMN'
    previous=0
    result=[]
    for ref in mentions:
        name=names.get(ref.id)
        first=offsets.get(ref.start,-1)
        if not name or first<previous:raise ValueError('Choose a current drawing member')
        label='@'+name
        last=first+len(label)
        if (text[first:last].lower()!=label.lower()
                or first and (word(text[first-1]) or text[first-1]=='@')
                or last<len(text) and (word(text[last]) or text[last]=='-')):
            raise ValueError('Check the mentioned name')
        previous=last
        result.append(dict(id=ref.id,start=ref.start,end=ref.start+len(label.encode('utf-16-le'))//2))
    return result

class ReviewService(Store):
    def __init__(self,path,initialize=True):
        super().__init__(path,initialize);
        if initialize:
            self.db.execute('PRAGMA journal_mode=WAL')
            self.db.executescript(SCHEMA+LIVE_SCHEMA+sheet_reviews.SCHEMA)
        self.db.row_factory=sqlite3.Row
    def require_member(self,doc,actor):
        if not self.db.execute('SELECT 1 FROM members m JOIN active_documents d ON d.id=m.doc WHERE m.doc=? AND m.actor=?',(doc,actor)).fetchone(): raise PermissionError('Document access denied')
        if getattr(actor,'projects',None) is not None:
            row=self.db.execute('SELECT project FROM document_projects WHERE doc=?',(doc,)).fetchone()
            if not row or row[0] not in actor.projects:raise PermissionError('ERP project access denied')
    def document(self,doc,actor):
        self.require_member(doc,actor)
        return dict(self.db.execute('SELECT * FROM documents WHERE id=?',(doc,)).fetchone())
    def documents(self,actor):
        rows=self.db.execute(f'''SELECT d.*,p.project,{sheet_reviews.SUMMARY},(SELECT COALESCE(MAX(seq),0) FROM live_events WHERE doc=d.id) AS version,
            (SELECT COUNT(*) FROM revisions WHERE doc=d.id) AS pdf_version
            FROM active_documents d JOIN members m ON m.doc=d.id LEFT JOIN document_projects p ON p.doc=d.id
            WHERE m.actor=? ORDER BY d.title,d.id''',(actor,))
        projects=getattr(actor,'projects',None)
        return [dict(id=r['id'],title=r['title'],owner=r['owner'],version=r['version'],pdf_version=r['pdf_version'],review=json.loads(r['review_summary']))
                for r in rows if projects is None or r['project'] in projects]
    def delete_document(self,doc,actor,version):
        from .workflow import Conflict
        try:
            self.db.execute('BEGIN IMMEDIATE')
            if self.document(doc,actor)['owner']!=actor:raise PermissionError('Drawing owner required')
            current=self.db.execute('SELECT COALESCE(MAX(seq),0) FROM live_events WHERE doc=?',(doc,)).fetchone()[0]
            if version!=current:raise Conflict('PDF changed. Refresh the list.')
            self.db.execute('INSERT INTO deleted_documents VALUES (?,?,?,?)',(doc,actor,now(),version))
            self.db.commit()
        except BaseException:
            self.db.rollback()
            raise
        return {'document_id':doc}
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
        inserted=self.db.execute('INSERT INTO revisions SELECT ?,id,?,?,?,? FROM active_documents WHERE id=?',
            (rev,actor,str(original),str(manifest),now(),doc))
        if not inserted.rowcount:raise PermissionError('Document access denied')
    def revision(self,rev,actor):
        row=self.db.execute('SELECT * FROM revisions WHERE id=?',(rev,)).fetchone()
        if row is None: raise KeyError(rev)
        self.require_member(row['doc'],actor);return dict(row)
    def reactions(self,rev,actor):
        self.revision(rev,actor)
        return [dict(row) for row in self.db.execute("""
            SELECT r.target,r.actor,r.emoji,MAX(r.version) AS version FROM review_reactions r
            WHERE r.revision=? AND (r.target='' OR EXISTS (SELECT 1 FROM issues WHERE id=r.target
                AND json_extract(body,'$.revision_id')=r.revision AND json_extract(body,'$.deleted_at') IS NULL)
                OR EXISTS (SELECT 1 FROM shared_markups WHERE id=r.target AND revision_id=r.revision AND deleted_at IS NULL))
            GROUP BY r.target,r.actor""",(rev,))]
    def react(self,rev,actor,target,emoji,version):
        from .workflow import Conflict
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            self.revision(rev,actor)
            if target and not self.db.execute('SELECT 1 FROM shared_markups WHERE id=? AND revision_id=? AND deleted_at IS NULL',
                                              (target,rev)).fetchone():
                if self.get(target).revision_id!=rev:raise KeyError(target)
            current=self.db.execute('SELECT COALESCE(MAX(version),0) FROM review_reactions WHERE revision=? AND target=? AND actor=?',
                                    (rev,target,actor)).fetchone()[0]
            if current!=version:raise Conflict('Reaction changed. Please try again.')
            self.db.execute('INSERT INTO review_reactions(revision,target,actor,emoji,version) VALUES(?,?,?,?,?)',
                            (rev,target,actor,emoji,version+1))
        return dict(target=target,actor=actor,emoji=emoji,version=version+1)
    def revisions(self,doc,actor):
        self.require_member(doc,actor)
        return [dict(r) for r in self.db.execute('''SELECT id,doc,author,created,
            ROW_NUMBER() OVER (ORDER BY rowid) AS pdf_version FROM revisions WHERE doc=? ORDER BY rowid DESC''',(doc,))]
    def issue_view(self,issue,actor):
        i=self.get(issue);self.require_member(i.document_id,actor)
        d=self.db.execute('SELECT * FROM details JOIN correction_numbers USING(issue) WHERE issue=?',(issue,)).fetchone()
        result=asdict(i);result.update(priority=d['priority'],due=d['due'],shape=json.loads(d['shape']),correction_number=d['correction_number'])
        result['comments']=[comment_json(r) for r in self.db.execute(f'SELECT {COMMENT_COLUMNS} FROM visible_comments t WHERE issue=? ORDER BY created,position',(issue,))]
        result['attachments']=[dict(r) for r in self.db.execute('SELECT id,actor,name,created FROM visible_attachments WHERE issue=? ORDER BY created,position',(issue,))]
        result['history']=[json.loads(r[0]) for r in self.db.execute('SELECT body FROM review_events WHERE issue_id=? ORDER BY version',(issue,))]
        result['activity']=[dict(r) for r in self.db.execute('SELECT actor,kind,ref,created FROM activity WHERE issue=? ORDER BY created',(issue,))]
        return result
    def issues(self,doc,actor,*,in_transaction=False):
        """Load a consistent document snapshot in a fixed number of indexed queries."""
        if not in_transaction:self.db.execute('BEGIN')
        try:
            self.require_member(doc,actor)
            result={}
            for r in self.db.execute("""SELECT i.id,i.body,d.priority,d.due,d.shape,n.correction_number
                    FROM issues i JOIN details d ON d.issue=i.id JOIN correction_numbers n ON n.issue=i.id
                    WHERE n.doc=? AND json_extract(i.body,'$.deleted_at') IS NULL ORDER BY n.correction_number""",(doc,)):
                item=json.loads(r['body']);item.update(priority=r['priority'],due=r['due'],shape=json.loads(r['shape']),comments=[],attachments=[],history=[],activity=[]);result[r['id']]=item
                item['correction_number']=r['correction_number']
            queries=(
                ('comments',f'SELECT t.issue,{COMMENT_COLUMNS},t.position FROM visible_comments t'),
                ('attachments','SELECT t.issue,t.id,t.actor,t.name,t.created,t.position FROM visible_attachments t'),
                ('activity','SELECT t.issue,t.actor,t.kind,t.ref,t.created,t.rowid AS position FROM activity t'),
            )
            for name,query in queries:
                for row in self.db.execute(query+" JOIN issues i ON i.id=t.issue WHERE json_extract(i.body,'$.document_id')=? AND json_extract(i.body,'$.deleted_at') IS NULL ORDER BY t.created,position",(doc,)):
                    item=comment_json(row) if name=='comments' else dict(row)
                    item.pop('position')
                    key=item.pop('issue');result[key][name].append(item)
            for row in self.db.execute("SELECT t.issue_id,t.body FROM review_events t JOIN issues i ON i.id=t.issue_id WHERE json_extract(i.body,'$.document_id')=? AND json_extract(i.body,'$.deleted_at') IS NULL ORDER BY t.issue_id,t.version",(doc,)):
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
            return {'members':[r[0] for r in self.db.execute('SELECT actor FROM members WHERE doc=?',(doc,))], 'revisions':revisions,'issues':self.issues(doc,actor,in_transaction=True),'markups':self.markups(doc,actor),'revision':selected['id'],'manifest':manifest,'seq':head}
        finally:self.db.rollback()
    def issue_delta(self,doc,actor,refs):
        """Fetch only affected issues; enforce membership and document boundary."""
        self.db.execute('BEGIN')
        try:
            self.require_member(doc,actor)
            result=[]
            for ref in dict.fromkeys(refs):
                i=self.get(ref,include_deleted=True)
                if i.document_id!=doc:raise PermissionError('Issue outside document')
                result.append({'id':i.id,'document_id':doc,'version':i.version,'deleted_at':i.deleted_at}
                              if i.deleted_at else self.issue_view(ref,actor))
            return result
        finally:self.db.rollback()
    def revit_corrections(self,actor,after=''):
        if after and (len(after)!=32 or any(c not in '0123456789abcdef' for c in after)):
            raise ValueError('Invalid cursor')
        projects=getattr(actor,'projects',None)
        sql="""SELECT i.body,n.correction_number,doc.title,
            json_extract(i.body,'$.revit') IS NULL AND EXISTS(
              SELECT 1 FROM review_events e WHERE e.issue_id=i.id
              AND json_extract(e.body,'$.kind')='revit_unlinked') AS unlinked
            FROM members m JOIN active_documents doc ON doc.id=m.doc
            LEFT JOIN document_projects p ON p.doc=doc.id
            JOIN issues i ON json_extract(i.body,'$.document_id')=doc.id
            JOIN correction_numbers n ON n.issue=i.id
            WHERE m.actor=? AND (? IS NULL OR p.project IN (SELECT value FROM json_each(?)))
            AND i.id>? AND json_extract(i.body,'$.deleted_at') IS NULL
            AND (json_extract(i.body,'$.revit') IS NOT NULL OR
              (json_extract(i.body,'$.assignee')=? AND json_extract(i.body,'$.status')<>'approved'))
            ORDER BY i.id LIMIT 201"""
        scope=None if projects is None else json.dumps(list(projects))
        items=[]
        for row in self.db.execute(sql,(actor,scope,scope,after,actor)):
            item=json.loads(row['body'])
            items.append({k:item.get(k) for k in ('id','version','page','status','revit')} |
                dict(title=row['title'][:120],instruction=item['instruction'][:300],
                     correction_number=row['correction_number'],mine=int(item['assignee']==actor),unlinked=row['unlinked']))
        return dict(actor=str(actor),next=items[199]['id'] if len(items)>200 else None,items=items[:200])
    def my_work(self,actor,*,history=False):
        """Cross-drawing work queue with the assignee's latest submitted corrections."""
        reviewer=actor.profile['role']=='reviewer' and not history
        role='reviewer' if reviewer else 'assignee'
        statuses=("('pending_approval','approved')" if history else "('pending_approval')" if reviewer
                  else "('open','in_progress','revision_requested')")
        event_join="JOIN review_events e ON e.issue_id=i.id AND e.version=i.version" if history else ""
        order=("json_extract(e.body,'$.at') DESC,i.id" if history else
               "CASE d.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, d.due IS NULL,d.due,i.id")
        sql=f"""SELECT i.body,d.priority,d.due,doc.title,p.project,n.correction_number,
            (SELECT json_group_array(json_extract(value,'$.page')) FROM json_each(d.shape,'$.additional')) AS extra_pages FROM issues i
            JOIN correction_numbers n ON n.issue=i.id
            JOIN details d ON d.issue=i.id JOIN active_documents doc ON doc.id=json_extract(i.body,'$.document_id')
            JOIN members m ON m.doc=doc.id AND m.actor=? LEFT JOIN document_projects p ON p.doc=doc.id {event_join}
            WHERE json_extract(i.body,'$.{role}')=? AND json_extract(i.body,'$.status') IN {statuses}
            AND json_extract(i.body,'$.deleted_at') IS NULL
            ORDER BY {order}"""
        result=[];projects=getattr(actor,'projects',None)
        for r in self.db.execute(sql,(actor,actor)):
            if projects is not None and r['project'] not in projects:continue
            i=json.loads(r['body']);result.append({k:i[k] for k in ('id','document_id','revision_id','page','instruction','status','assignee','reviewer','version')}|{'priority':r['priority'],'due':r['due'],'title':r['title']})
            result[-1]['correction_number']=r['correction_number']
            result[-1].update(task_counts(i['page'],r['extra_pages']))
            if history and len(result)==100:break
        return result
    def markups(self,doc,actor,refs=()):
        self.require_member(doc,actor)
        condition="id IN (SELECT value FROM json_each(?))" if refs else "deleted_at IS NULL"
        args=(doc,json.dumps(refs)) if refs else (doc,)
        result=[]
        for row in self.db.execute('SELECT * FROM shared_markups WHERE document_id=? AND '+condition+' ORDER BY rowid',args):
            if row['deleted_at']:
                result.append({k:row[k] for k in ('id','document_id','version','deleted_at')})
            else:
                shape=json.loads(row['shape'])
                result.append(dict(row,shape=shape,anchor=shape['points'][0],status='markup',layer_id='base'))
        return result
    def markup_row(self,id,actor):
        row=self.db.execute('SELECT * FROM shared_markups WHERE id=? AND deleted_at IS NULL',(id,)).fetchone()
        if not row:raise KeyError(id)
        self.require_member(row['document_id'],actor)
        return row
    def create_markup(self,doc,actor,body,image=None):
        original=self.revision(body.revision,actor)
        if original['doc']!=doc:raise ValueError('Invalid revision')
        manifest=json.loads(Path(original['manifest']).read_text())
        if not any(p['page']==body.page for p in manifest['pages']):raise ValueError('Invalid page')
        shape=geometry(body.shape)
        check_destination(shape,manifest)
        if shape['kind']=='image':
            if not image:raise ValueError('Choose an image')
            shape['image']=image[0]
        id=uid()
        try:
            self.db.execute('BEGIN IMMEDIATE')
            self.require_member(doc,actor)
            self.db.execute('INSERT INTO shared_markups VALUES (?,?,?,?,?,?,?,0,?,NULL)',
                (id,doc,body.revision,body.page,str(actor),body.instruction.strip(),json.dumps(shape),now()))
            if image:
                self.db.execute('INSERT INTO attachments VALUES (?,?,?,?,?,?)',
                    (image[0],id,str(actor),'Markup image.jpg',str(image[1]),now()))
            self.db.commit()
        except BaseException:self.db.rollback();raise
        return self.markups(doc,actor,[id])[0]
    def change_markup(self,id,actor,version,body=None):
        from .workflow import Conflict
        try:
            self.db.execute('BEGIN IMMEDIATE')
            row=self.markup_row(id,actor)
            if row['author']!=actor:raise PermissionError('Markup author required')
            if version!=row['version']:raise Conflict('Stale markup version')
            instruction,shape,at=row['instruction'],row['shape'],now()
            if body is not None:
                updated=geometry(body.shape)
                original=self.revision(row['revision_id'],actor)
                check_destination(updated,json.loads(Path(original['manifest']).read_text()))
                if updated['kind']=='image':
                    previous=json.loads(shape)
                    if previous['kind']!='image':raise ValueError('Place a new image separately')
                    updated['image']=previous['image']
                shape,instruction=json.dumps(updated),body.instruction.strip()
            self.db.execute('UPDATE shared_markups SET instruction=?,shape=?,version=version+1,changed=?,deleted_at=? WHERE id=?',
                (instruction,shape,at,at if body is None else None,id))
            self.db.commit()
        except BaseException:self.db.rollback();raise
        return self.markups(row['document_id'],actor,[id])[0]
    def assign(self,doc,revision,page,actor,assignee,instruction,shape,priority,due,*,image=None):
        reviewer=self.document(doc,actor)['owner']
        if assignee in (actor,reviewer):raise ValueError('Choose someone other than yourself or the drawing reviewer')
        self.require_member(doc,assignee)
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
        shape=task_geometry(shape)
        check_destination(shape,m)
        if shape.get('page',page)!=page:raise ValueError('Invalid primary sheet')
        if shape['kind']=='image':
            if not image:raise ValueError('Choose an image')
            shape['image']=image[0]
        i=Issue(uid(),doc,revision,page,Point(**shape['points'][0]),instruction.strip(),assignee,reviewer)
        # All assignment records and notification created in one transaction.
        try:
            self.db.execute('BEGIN IMMEDIATE')
            self.require_member(doc,actor)
            self.db.execute('INSERT INTO issues VALUES (?,?,?)',(i.id,0,json.dumps(asdict(i))))
            self.db.execute('INSERT INTO details VALUES (?,?,?,?)',(i.id,priority,due,json.dumps(shape)))
            if image and shape['kind']=='image':
                self.db.execute('INSERT INTO attachments VALUES (?,?,?,?,?,?)',
                    (image[0],i.id,str(actor),'Markup image.jpg',str(image[1]),now()))
            payload=json.dumps({'issue_id':i.id,'version':0,'actor':actor,'after':'open','recipient':assignee,'at':now()})
            self.db.execute('INSERT INTO review_events VALUES (?,?,?)',(i.id,0,payload))
            self.db.execute('INSERT INTO outbox(event_key,recipient,body) VALUES (?,?,?)',(i.id+':0',assignee,payload));self.db.commit()
        except BaseException:self.db.rollback();raise
        return self.issue_view(i.id,actor)
    def _can_withdraw_markup(self,issue,actor):
        if issue.reviewer==actor and actor.profile['role']=='reviewer':
            return True
        if issue.status!=Status.OPEN:
            return False
        creation=self.db.execute('SELECT body FROM review_events WHERE issue_id=? AND version=0',(issue.id,)).fetchone()
        return creation is not None and json.loads(creation['body']).get('actor')==actor

    def edit(self,issue,actor,version,instruction=None,shape=None,priority=None,due=None,*,remove_index=None):
        from dataclasses import replace
        from .workflow import Conflict
        if type(version) is not int or version<0:raise ValueError('Invalid version')
        try:
            self.db.execute('BEGIN IMMEDIATE');i=self.get(issue);self.require_member(i.document_id,actor)
            reviewer=i.reviewer==actor and actor.profile['role']=='reviewer'
            assignee=i.assignee==actor and actor.profile['role']=='employee'
            if remove_index is not None:
                if not self._can_withdraw_markup(i,actor):raise PermissionError('Task creator or reviewer required')
                if i.status!=Status.OPEN:raise Conflict('This task has already started')
            elif not (reviewer or assignee):raise PermissionError('Assigned reviewer or assignee required')
            if i.version!=version:raise Conflict('Stale issue version')
            editable_statuses=(Status.OPEN,) if reviewer else (Status.OPEN,Status.IN_PROGRESS,Status.REVISION)
            if i.status not in editable_statuses:raise ValueError('This correction cannot be edited in its current status')
            previous=dict(self.db.execute('SELECT priority,due,shape FROM details WHERE issue=?',(issue,)).fetchone());previous['shape']=json.loads(previous['shape'])
            if remove_index is not None:
                first=previous['shape'].copy()
                parts=[first,*first.pop('additional',[])]
                if len(parts)<2 or type(remove_index) is not int or not 0<=remove_index<len(parts):
                    raise ValueError('Select one of at least two markups')
                if parts[remove_index].get('locked'):raise Conflict('Unlock this markup before removing it')
                parts.pop(remove_index)
                parts=[{'page':i.page,**part} for part in parts]
                shape=dict(parts[0],additional=parts[1:])
                instruction=i.instruction
            if not isinstance(instruction,str) or not instruction.strip() or len(instruction)>4000:raise ValueError('Invalid instruction')
            shape=task_geometry(shape)
            changed=replace(i,page=shape.get('page',i.page),instruction=instruction.strip(),anchor=Point(**shape['points'][0]),version=version+1)
            if assignee or remove_index is not None:priority,due=previous['priority'],previous['due']
            if priority not in {'low','normal','high','urgent'}:raise ValueError('Invalid priority')
            if due is not None:date.fromisoformat(due)
            if previous['shape'].get('additional') and 'additional' not in shape:
                raise ValueError('Refresh Review to edit all task markups')
            if 'page' in previous['shape'] and 'page' not in shape:
                raise ValueError('Refresh Review to edit all task sheets')
            if shape['kind']=='region' or shape.get('additional') or 'page' in shape:
                r=self.revision(i.revision_id,actor)
                check_destination(shape,json.loads(Path(r['manifest']).read_text()))
            if shape['kind']=='image':
                if not previous['shape'].get('image'):raise ValueError('Place the image as a new correction')
                shape['image']=previous['shape']['image']
            recipient=i.assignee if reviewer or remove_index is not None else i.reviewer
            payload=json.dumps({'issue_id':issue,'version':changed.version,'actor':str(actor),'before':i.status,'after':i.status,'recipient':recipient,'kind':'markup_edited','at':now(),'previous':{'instruction':i.instruction,**previous},'updated':{'instruction':changed.instruction,'shape':shape,'priority':priority,'due':due}})
            if self.db.execute('UPDATE issues SET version=?,body=? WHERE id=? AND version=?',(changed.version,json.dumps(asdict(changed)),issue,version)).rowcount!=1:raise Conflict('Stale issue version')
            self.db.execute('UPDATE details SET priority=?,due=?,shape=? WHERE issue=?',(priority,due,json.dumps(shape),issue))
            self.db.execute('INSERT INTO review_events VALUES (?,?,?)',(issue,changed.version,payload))
            self.db.execute('INSERT INTO outbox(event_key,recipient,body) VALUES (?,?,?)',(f'{issue}:{changed.version}',recipient,payload));self.db.commit()
        except BaseException:self.db.rollback();raise
        return self.issue_view(issue,actor)
    def set_revit_target(self,issue,actor,version,target):
        import re
        from dataclasses import replace
        from .workflow import Conflict
        unique_id=r'[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}-(?:[a-f0-9]{8}|[a-f0-9]{16})'
        if target is not None and (set(target)!={'model','view','element'}
                or not re.fullmatch('[a-f0-9]{64}',target['model'])
                or any(not re.fullmatch(unique_id,target[key]) for key in ('view','element'))
                or target['view']==target['element']):
            raise ValueError('Invalid Revit selection')
        try:
            self.db.execute('BEGIN IMMEDIATE')
            current=self.get(issue)
            self.require_member(current.document_id,actor)
            if actor!=current.assignee and not (actor==current.reviewer and actor.profile['role']=='reviewer'):
                raise PermissionError('Reviewer or assignee required')
            if current.version!=version:raise Conflict('Stale issue version')
            if current.status==Status.APPROVED:raise Conflict('This correction is approved')
            if current.revit!=target:
                changed=replace(current,version=version+1,revit=target)
                event={'issue_id':issue,'version':changed.version,'actor':str(actor),'recipient':str(actor),
                       'before':current.status,'after':current.status,'at':now(),
                       'kind':'revit_linked' if target else 'revit_unlinked','previous':current.revit,'updated':target}
                self.db.execute('UPDATE issues SET version=?,body=? WHERE id=? AND version=?',
                                (changed.version,json.dumps(asdict(changed)),issue,version))
                self.db.execute('INSERT INTO review_events VALUES (?,?,?)',(issue,changed.version,json.dumps(event)))
            self.db.commit()
        except BaseException:
            self.db.rollback()
            raise
        return self.issue_view(issue,actor)
    def delete_markup(self,issue,actor,version):
        from dataclasses import replace
        from .workflow import Conflict
        if type(version) is not int or version<0:raise ValueError('Invalid version')
        try:
            self.db.execute('BEGIN IMMEDIATE')
            current=self.get(issue)
            self.require_member(current.document_id,actor)
            if not self._can_withdraw_markup(current,actor):raise PermissionError('Task creator or reviewer required')
            if current.version!=version:raise Conflict('Stale issue version')
            deleted=replace(current,deleted_at=now(),version=current.version+1)
            if self.db.execute('UPDATE issues SET version=?,body=? WHERE id=? AND version=?',
                               (deleted.version,json.dumps(asdict(deleted)),issue,version)).rowcount!=1:
                raise Conflict('Stale issue version')
            event={'issue_id':issue,'version':deleted.version,'actor':str(actor),'recipient':str(actor),
                   'before':current.status,'after':current.status,'kind':'markup_deleted','at':deleted.deleted_at}
            self.db.execute('INSERT INTO review_events VALUES (?,?,?)',(issue,deleted.version,json.dumps(event)))
            self.db.commit()
        except BaseException:
            self.db.rollback()
            raise
        return {'id':issue,'document_id':current.document_id,'version':deleted.version,'deleted_at':deleted.deleted_at}
    def advance(self,issue,actor,version,target,evidence=None,reason=None,attachment=None,note=None):
        i=self.get(issue);self.require_member(i.document_id,actor)
        if type(version) is not int or version<0:raise ValueError('Invalid version')
        if target==Status.PENDING and evidence:
            r=self.revision(evidence,actor)
            if r['doc']!=i.document_id or r['author']!=actor or evidence==i.evidence_revision:raise ValueError('Use a new corrected revision uploaded by assignee')
            manifest=json.loads(Path(r['manifest']).read_text());original=self.revision(i.revision_id,actor)
            if manifest['source_sha256']==json.loads(Path(original['manifest']).read_text())['source_sha256']:raise ValueError('Corrected PDF is identical to original')
            if i.evidence_revision and manifest['source_sha256']==json.loads(Path(self.revision(i.evidence_revision,actor)['manifest']).read_text())['source_sha256']:raise ValueError('Corrected PDF is identical to previous submission')
        if target==Status.PENDING and attachment:
            r=self.db.execute('SELECT 1 FROM visible_attachments WHERE id=? AND issue=? AND actor=?',(attachment,issue,actor)).fetchone()
            if not r or attachment==i.evidence_attachment:raise ValueError('Use new supporting evidence uploaded by the assignee')
        if reason is not None and (not isinstance(reason,str) or len(reason)>4000):raise ValueError('Invalid reason')
        self.change(issue,actor,version,Status(target),evidence_revision=evidence,rejection_reason=reason,evidence_attachment=attachment,note=note)
        return self.issue_view(issue,actor)
    def mentionable(self,doc,actor):
        self.require_member(doc,actor)
        ids={row[0] for row in self.db.execute('SELECT actor FROM members WHERE doc=? AND actor<>?',(doc,actor))}
        if actor.projects is not None:
            project=self.db.execute('SELECT project FROM document_projects WHERE doc=?',(doc,)).fetchone()[0]
            ids.intersection_update(actor.projects[project])
        return [dict(id=k,name=p['name']) for k,p in actor.directory.items() if k in ids]
    def comment(self,issue,actor,text,mentions=(),*,image=None):
        if not isinstance(text,str) or (not text.strip() and not (image and text=='')) or len(text)>4000:raise ValueError('Invalid comment')
        id=image[0] if image else uid()
        stamp=now()
        try:
            self.db.execute('BEGIN IMMEDIATE');i=self.get(issue);self.require_member(i.document_id,actor)
            text=text.strip()
            refs=mention_ranges(text,mentions,self.mentionable(i.document_id,actor)) if mentions else []
            self.db.execute('INSERT INTO comments VALUES (?,?,?,?,?)',(id,issue,actor,text,stamp))
            self.db.execute('INSERT INTO activity VALUES (?,?,?,?,?,?)',(uid(),issue,actor,'comment',id,stamp))
            if image:
                # One server-issued key pairs a screenshot with its comment.
                self.db.execute('INSERT INTO attachments VALUES (?,?,?,?,?,?)',(id,issue,actor,'Screenshot.jpg',str(image[1]),stamp))
                self.db.execute('INSERT INTO activity VALUES (?,?,?,?,?,?)',(uid(),issue,actor,'attachment',id,stamp))
            self._save_mentions(issue,id,actor,stamp,refs)
            self.db.commit()
        except BaseException:self.db.rollback();raise
        return self.issue_view(issue,actor)
    def _save_mentions(self,issue,id,actor,stamp,refs,previous=()):
        # Keep read receipts for unchanged recipients. Mentions only go to the local inbox.
        before={ref['id'] for ref in previous}
        after={ref['id'] for ref in refs}
        if refs or previous:
            self.db.execute('INSERT OR REPLACE INTO comment_refs VALUES (?,?)',(id,json.dumps(refs)))
        for recipient in before-after:
            self.db.execute("""DELETE FROM outbox WHERE recipient=? AND event_key LIKE 'mention:%'
                AND json_extract(body,'$.comment_id')=?""",(recipient,id))
        for recipient in after-before:
            event=dict(kind='mention',issue_id=issue,actor=actor,recipient=recipient,comment_id=id,at=stamp)
            self.db.execute('INSERT INTO outbox(event_key,recipient,body,delivered) VALUES (?,?,?,1)',
                            ('mention:'+uid(),recipient,json.dumps(event)))
    def change_comment(self,issue,id,actor,version,text=None,mentions=(),*,remove=False):
        from .workflow import Conflict
        try:
            self.db.execute('BEGIN IMMEDIATE')
            i=self.get(issue)
            self.require_member(i.document_id,actor)
            row=self.db.execute(f'SELECT {COMMENT_COLUMNS} FROM visible_comments t WHERE issue=? AND id=?',(issue,id)).fetchone()
            if not row:raise KeyError('Comment not found')
            if row['actor']!=actor:raise PermissionError('Comment author required')
            if row['version']!=version:raise Conflict('Stale comment version')
            if remove:
                text,mentions='',()
            elif not isinstance(text,str) or len(text)>4000 or (not text.strip() and not (row['screenshot'] and text=='')):
                raise ValueError('Invalid comment')
            text=text.strip()
            refs=mention_ranges(text,mentions,self.mentionable(i.document_id,actor)) if mentions else []
            stamp=now()
            self.db.execute('INSERT INTO comment_changes VALUES (?,?,?,?,?,?,?)',
                            (id,version+1,actor,stamp,row['text'],row['mentions'] or '[]',remove))
            self.db.execute('UPDATE comments SET text=? WHERE id=?',(text,id))
            self._save_mentions(issue,id,actor,stamp,refs,json.loads(row['mentions'] or '[]'))
            kind='comment deleted' if remove else 'comment edited'
            self.db.execute('INSERT INTO activity VALUES (?,?,?,?,?,?)',(uid(),issue,actor,kind,id,stamp))
            self.db.execute("INSERT INTO live_events(doc,kind,ref) VALUES(?,'comment',?)",(i.document_id,issue))
            self.db.commit()
        except BaseException:self.db.rollback();raise
        return self.issue_view(issue,actor)
    def add_attachment(self,id,issue,actor,name,path):
        stamp=now()
        try:
            self.db.execute('BEGIN IMMEDIATE');i=self.get(issue);self.require_member(i.document_id,actor)
            self.db.execute('INSERT INTO attachments VALUES (?,?,?,?,?,?)',(id,issue,actor,name,str(path),stamp));self.db.execute('INSERT INTO activity VALUES (?,?,?,?,?,?)',(uid(),issue,actor,'attachment',id,stamp));self.db.commit()
        except BaseException:self.db.rollback();raise
    def notifications(self,actor,*,details=False):
        rows=self.db.execute('SELECT o.event_key,o.body,s.event_key IS NOT NULL AS seen FROM outbox o LEFT JOIN seen s ON s.event_key=o.event_key AND s.actor=o.recipient WHERE o.recipient=? ORDER BY o.rowid DESC LIMIT 100',(actor,))
        result=[]
        for r in rows:
            event=json.loads(r[1])
            try:
                issue=self.get(event['issue_id'])
                self.require_member(issue.document_id,actor)
            except (PermissionError,KeyError):continue
            item={**event,'key':r[0],'seen':bool(r[2])}
            if details and event.get('kind')=='mention':
                item['message']=self.db.execute('SELECT text FROM comments WHERE id=?',(event['comment_id'],)).fetchone()[0]
            if details:
                drawing=self.db.execute("""SELECT title,correction_number,
                    (SELECT json_group_array(json_extract(value,'$.page')) FROM json_each(t.shape,'$.additional')) AS extra_pages
                    FROM documents d JOIN correction_numbers n ON n.doc=d.id JOIN details t ON t.issue=n.issue
                    WHERE n.issue=?""",(issue.id,)).fetchone()
                item.update(instruction=issue.instruction,page=issue.page,title=drawing['title'],
                            correction_number=drawing['correction_number'],**task_counts(issue.page,drawing['extra_pages']))
            result.append(item)
        return result
    def read_notification(self,actor,key):
        self.db.execute('INSERT OR IGNORE INTO seen SELECT recipient,event_key FROM outbox WHERE recipient=? AND event_key=?',(actor,key))
