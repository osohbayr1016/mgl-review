"""Local transactional review storage proof of concept; not a public API."""
import json
import sqlite3
from datetime import datetime, timezone
from dataclasses import asdict
from .workflow import Issue, Point, Status, Conflict, transition

SCHEMA = '''
CREATE TABLE IF NOT EXISTS issues(id TEXT PRIMARY KEY, version INTEGER NOT NULL, body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS review_events(issue_id TEXT NOT NULL, version INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(issue_id,version));
CREATE TABLE IF NOT EXISTS outbox(event_key TEXT PRIMARY KEY, recipient TEXT NOT NULL, body TEXT NOT NULL, delivered INTEGER NOT NULL DEFAULT 0);
'''

def decode_issue(raw):
    obj=json.loads(raw); obj['anchor']=Point(**obj['anchor']); obj['status']=Status(obj['status']); return Issue(**obj)

class Store:
    def __init__(self,path,initialize=True):
        self.db=sqlite3.connect(path,timeout=5,isolation_level=None)
        if initialize:self.db.executescript(SCHEMA)
    def close(self): self.db.close()
    def create(self,issue):
        if issue.version != 0 or issue.status != Status.OPEN: raise ValueError('New issue must be open')
        try:
            self.db.execute('BEGIN IMMEDIATE')
            self.db.execute('INSERT INTO issues VALUES (?,?,?)',(issue.id,issue.version,json.dumps(asdict(issue))))
            payload=json.dumps({'issue_id':issue.id,'version':0,'actor':issue.reviewer,'after':Status.OPEN,'recipient':issue.assignee})
            self.db.execute('INSERT INTO review_events VALUES (?,?,?)',(issue.id,0,payload))
            self.db.execute('INSERT INTO outbox(event_key,recipient,body) VALUES (?,?,?)',(f'{issue.id}:0',issue.assignee,payload))
            self.db.commit()
        except BaseException:
            self.db.rollback(); raise
    def get(self,issue_id,*,include_deleted=False):
        row=self.db.execute('SELECT body FROM issues WHERE id=?',(issue_id,)).fetchone()
        if row is None: raise KeyError(issue_id)
        issue=decode_issue(row[0])
        if issue.deleted_at and not include_deleted: raise KeyError(issue_id)
        return issue
    def change(self,issue_id,actor,version,target,**kwargs):
        try:
            self.db.execute('BEGIN IMMEDIATE')
            current=self.get(issue_id)
            new,event=transition(current,str(actor),version,target,**kwargs)
            changed=self.db.execute('UPDATE issues SET version=?,body=? WHERE id=? AND version=?',(new.version,json.dumps(asdict(new)),new.id,version)).rowcount
            if changed!=1: raise Conflict('Stale issue version')
            payload=json.dumps(dict(asdict(event),at=datetime.now(timezone.utc).isoformat()))
            self.db.execute('INSERT INTO review_events VALUES (?,?,?)',(new.id,new.version,payload))
            self.db.execute('INSERT INTO outbox(event_key,recipient,body) VALUES (?,?,?)',(event.idempotency_key,event.recipient,payload))
            self.db.commit(); return new
        except BaseException:
            self.db.rollback(); raise
    def pending(self):
        return self.db.execute('SELECT event_key,recipient,body FROM outbox WHERE delivered=0 ORDER BY rowid').fetchall()
    def mark_delivered(self,key):
        self.db.execute('UPDATE outbox SET delivered=1 WHERE event_key=?',(key,))
