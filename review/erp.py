"""ERP adapter contract. Server-to-server only; production ERP bridge not installed.
An ERP bridge must redeem a short-lived, one-use code bound to state, and
return an opaque session reference. It must revalidate identity and permissions.
"""
import hashlib, re, secrets, sqlite3, time
from contextlib import closing
from urllib.parse import urlsplit
import httpx

ID = re.compile(r'^[A-Za-z0-9_.:@-]{1,128}$')
class BridgeError(Exception): pass
class Identity(str):
    def __new__(cls, value, profile, directory, projects=None):
        obj=super().__new__(cls,value);obj.profile=profile;obj.directory=directory;obj.projects=projects;return obj

def validate_identity(data):
    def valid(p):
        return isinstance(p,dict) and isinstance(p.get('id'),str) and ID.fullmatch(p['id']) and p.get('role') in ('reviewer','employee') and isinstance(p.get('name'),str) and 0<len(p['name'])<=240
    p=data.get('user'); directory=data.get('employees'); projects=data.get('projects')
    if not valid(p) or not isinstance(directory,list) or len(directory)>10000 or not all(valid(x) for x in directory) or not isinstance(projects,dict):raise BridgeError('Malformed ERP identity')
    if len({x['id'] for x in directory})!=len(directory):raise BridgeError('Duplicate employee')
    d={x['id']:{k:x[k] for k in ('id','name','role')} for x in directory};d[p['id']]={k:p[k] for k in ('id','name','role')}
    for key,members in projects.items():
        if not ID.fullmatch(key) or not isinstance(members,list) or not all(isinstance(x,str) and x in d for x in members) or p['id'] not in members:raise BridgeError('Malformed project scope')
    return Identity(p['id'],d[p['id']],d,{k:frozenset(v) for k,v in projects.items()})

class ERPBridge:
    def __init__(self,base,secret,transport=None):
        u=urlsplit(base)
        if u.scheme!='https' or not u.hostname or u.username or u.password or u.query or u.fragment:raise ValueError('ERP bridge requires HTTPS')
        if len(secret)<32:raise ValueError('ERP bridge secret too short')
        self.base=base.rstrip('/');self.secret=secret;self.transport=transport
    def call(self,path,body):
        try:
            with httpx.Client(timeout=5,follow_redirects=False,transport=self.transport) as c:
                r=c.post(self.base+path,json=body,headers={'Authorization':'Bearer '+self.secret});r.raise_for_status();data=r.json()
                if not isinstance(data,dict):raise ValueError('Expected object')
                return data
        except (httpx.HTTPError,ValueError) as exc:raise BridgeError('ERP bridge unavailable or rejected request') from exc
    def redeem(self,code,state):
        ref=self.call('/exchange',{'code':code,'state':state}).get('session')
        if not isinstance(ref,str) or not 16<=len(ref)<=2048:raise BridgeError('Invalid ERP session')
        return ref
    def identity(self,ref):return validate_identity(self.call('/identity',{'session':ref}))
    def notify(self,payload):
        if self.call('/notifications',payload).get('accepted') is not True:raise BridgeError('Notification not acknowledged')

class Sessions:
    def __init__(self,path):
        self.path=path
        with closing(sqlite3.connect(path,isolation_level=None)) as db:db.execute('CREATE TABLE IF NOT EXISTS erp_sessions(hash TEXT PRIMARY KEY,ref TEXT NOT NULL,expires INTEGER NOT NULL)')
    @staticmethod
    def digest(token):return hashlib.sha256(token.encode()).hexdigest()
    def issue(self,ref):
        token=secrets.token_urlsafe(32)
        with closing(sqlite3.connect(self.path,isolation_level=None)) as db:
            db.execute('DELETE FROM erp_sessions WHERE expires<=?',(int(time.time()),));db.execute('INSERT INTO erp_sessions VALUES (?,?,?)',(self.digest(token),ref,int(time.time())+28800))
        return token
    def get(self,token):
        if not token or len(token)>512:return None
        with closing(sqlite3.connect(self.path,isolation_level=None)) as db:
            row=db.execute('SELECT ref FROM erp_sessions WHERE hash=? AND expires>?',(self.digest(token),int(time.time()))).fetchone()
        return row[0] if row else None
    def revoke(self,token):
        with closing(sqlite3.connect(self.path,isolation_level=None)) as db:db.execute('DELETE FROM erp_sessions WHERE hash=?',(self.digest(token),))

def deliver_pending(service,bridge,public_origin,limit=100):
    """At-least-once delivery. ERP must dedupe by event_key atomically."""
    if not public_origin.startswith('https://'):raise ValueError('HTTPS review origin required')
    sent=0;failed=0
    rows=service.db.execute("SELECT o.event_key,o.recipient,o.body FROM outbox o JOIN issues i ON i.id=json_extract(o.body,'$.issue_id') JOIN document_projects p ON p.doc=json_extract(i.body,'$.document_id') JOIN active_documents d ON d.id=p.doc WHERE o.delivered=0 AND json_extract(i.body,'$.deleted_at') IS NULL ORDER BY o.rowid LIMIT ?",(limit,)).fetchall()
    for key,recipient,raw in rows:
        import json
        event=json.loads(raw);issue=service.get(event['issue_id'],include_deleted=True)
        if issue.deleted_at:continue
        project=service.db.execute('SELECT project FROM document_projects p JOIN active_documents d ON d.id=p.doc WHERE doc=?',(issue.document_id,)).fetchone()
        if project is None:continue # never export local pilot data
        try:
            bridge.notify({'event_key':key,'recipient':recipient,'project':project[0],'status':event['after'],'kind':event.get('kind','status_changed'),'issue_id':issue.id,'url':public_origin.rstrip('/')+'/?issue='+issue.id})
        except BridgeError:failed+=1;continue
        service.mark_delivered(key);sent+=1
    return {'sent':sent,'failed':failed}
