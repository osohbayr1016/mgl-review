import json,tempfile,unittest,time
from pathlib import Path
from urllib.parse import urlsplit,parse_qs
import httpx
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect
from review.app import create_app
from review.erp import ERPBridge,deliver_pending
from review.service import ReviewService
from review.live import presence
from test_api import ACCOUNTS,HEAD,pdf,client

class FakeERP:
    def __init__(self):
        self.users=[{'id':i,'name':a['name'],'role':a['role']} for i,a in ACCOUNTS.items()];self.project=['ceo','architect'];self.used=set();self.sent={};self.fail=True
    def __call__(self,r):
        assert r.headers['authorization']=='Bearer '+'s'*32
        b=json.loads(r.content);route=r.url.path
        if route=='/exchange':
            code=b['code'];identity=code.split(':')[0]
            if code in self.used or identity not in ACCOUNTS or not b['state']:return httpx.Response(403)
            self.used.add(code);return httpx.Response(200,json={'session':'erp-session-reference:'+identity})
        if route=='/identity':
            id=b['session'].split(':')[-1];p=next(u for u in self.users if u['id']==id)
            return httpx.Response(200,json={'user':p,'employees':self.users,'projects':{'project-a':self.project} if id in self.project else {}})
        if route=='/notifications':
            if self.fail:return httpx.Response(503)
            self.sent.setdefault(b['event_key'],b);return httpx.Response(200,json={'accepted':True})
        return httpx.Response(404)

def assign(c,doc,rev):
    r=c.post('/api/documents/'+doc+'/issues',json={'revision':rev,'page':1,'assignee':'architect','instruction':'Move door','shape':{'kind':'pin','points':[{'x':.5,'y':.5}]}});assert r.status_code==200,r.text;return r.json()['id']

class ERPTest(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup);self.fake=FakeERP();self.bridge=ERPBridge('https://erp.example','s'*32,httpx.MockTransport(self.fake));self.app=create_app(self.tmp.name,{},self.bridge,'https://erp.example/launch','https://review.example')
    def login(self,who):
        c=TestClient(self.app,base_url='https://review.example',headers=HEAD);r=c.get('/api/auth/erp/start?issue='+'a'*32,follow_redirects=False);state=parse_qs(urlsplit(r.headers['location']).query)['state'][0];self.assertEqual(c.get('/api/auth/erp/callback',params={'state':'wrong','code':who+':code'},follow_redirects=False).status_code,403);r=c.get('/api/auth/erp/callback',params={'state':state,'code':who+':code'},follow_redirects=False);self.assertEqual(r.status_code,303,r.text);self.assertEqual(r.headers['location'],'/?issue='+'a'*32);self.assertIn('Secure',r.headers['set-cookie']);return c
    def test_sso_directory_project_and_outbox(self):
        ceo=self.login('ceo');emp=self.login('architect');other=self.login('outsider');self.assertEqual(ceo.get('/api/me').json()['id'],'ceo');self.assertEqual(ceo.post('/api/login',json={'id':'ceo','token':ACCOUNTS['ceo']['token']}).status_code,404)
        self.assertEqual(ceo.post('/api/upload?title=Plan&project=project-a&member=outsider',content=pdf('bad')).status_code,403)
        r=ceo.post('/api/upload?title=Plan&project=project-a&member=architect',content=pdf('Original'));self.assertEqual(r.status_code,200,r.text);doc,rev=r.json()['document'],r.json()['revision'];i=assign(ceo,doc,rev)
        self.assertEqual(other.get('/api/documents').json(),[]);self.assertEqual(other.get('/api/issues/'+i).status_code,403);self.assertEqual(emp.get('/api/issues/'+i).status_code,200)
        with __import__('contextlib').closing(ReviewService(Path(self.tmp.name)/'review.sqlite')) as s:
            self.assertEqual(deliver_pending(s,self.bridge,'https://review.example'),{'sent':0,'failed':1});self.fake.fail=False;self.assertEqual(deliver_pending(s,self.bridge,'https://review.example'),{'sent':1,'failed':0});self.assertEqual(deliver_pending(s,self.bridge,'https://review.example'),{'sent':0,'failed':0});self.assertEqual(self.fake.sent[i+':0']['recipient'],'architect');self.assertEqual(self.fake.sent[i+':0']['url'],'https://review.example/?issue='+i)
        self.fake.project=['ceo'];self.assertEqual(emp.get('/api/documents').json(),[]);self.assertEqual(emp.get('/api/issues/'+i).status_code,403);self.assertEqual(emp.get('/api/notifications').json(),[])
        self.assertEqual(ceo.post('/api/logout').status_code,200);self.assertEqual(ceo.get('/api/me').status_code,401)
    def test_replayed_code_rejected(self):
        self.login('ceo');c=TestClient(self.app,base_url='https://review.example',headers=HEAD);r=c.get('/api/auth/erp/start',follow_redirects=False);state=parse_qs(urlsplit(r.headers['location']).query)['state'][0];self.assertEqual(c.get('/api/auth/erp/callback',params={'state':state,'code':'ceo:code'},follow_redirects=False).status_code,503)

class LiveTest(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup);self.app=create_app(self.tmp.name,ACCOUNTS);self.ceo=client(self.app,'ceo');self.emp=client(self.app,'architect');self.other=client(self.app,'outsider');r=self.ceo.post('/api/upload?title=Plan&member=architect',content=pdf('Original')).json();self.doc,self.rev=r['document'],r['revision'];self.url='/api/documents/'+self.doc+'/live';self.head={'origin':'http://testserver'}
    def receive(self,ws,typ,predicate=lambda x:True):
        for _ in range(20):
            m=ws.receive_json()
            if m['type']==typ and predicate(m):return m
        self.fail('Expected '+typ)
    def test_live_two_clients_replay_and_presence(self):
        with self.emp.websocket_connect(self.url,headers=self.head) as emp:
            self.receive(emp,'hello');initial=self.receive(emp,'snapshot');self.receive(emp,'presence');i=assign(self.ceo,self.doc,self.rev);m=self.receive(emp,'changes');self.assertEqual(m['events'][0]['ref'],i);seq=m['seq']
            with self.ceo.websocket_connect(self.url,headers=self.head) as ceo:
                self.receive(ceo,'hello');self.receive(ceo,'snapshot');self.receive(ceo,'presence');emp.send_json({'type':'presence','revision':self.rev,'page':1,'x':.2,'y':.3,'cx':.5,'cy':.5,'zoom':1,'rotation':0});p=self.receive(ceo,'presence',lambda m:any(x.get('x')==.2 for x in m['people']));self.assertTrue(any(x['actor']=='architect' for x in p['people']));r=self.emp.post('/api/issues/'+i+'/transition',json={'version':0,'target':'in_progress'});self.assertEqual(r.status_code,200);self.assertEqual(self.receive(ceo,'changes')['events'][0]['ref'],i)
        with self.emp.websocket_connect(self.url+'?after='+str(seq),headers=self.head) as ws:
            self.receive(ws,'hello');m=self.receive(ws,'changes');self.assertEqual(m['events'][0]['ref'],i);self.assertGreater(m['seq'],seq)
        self.assertEqual(self.other.get('/api/documents/'+self.doc+'/changes').status_code,403)
    def test_edit_is_versioned_and_live(self):
        i=assign(self.ceo,self.doc,self.rev);payload={'version':0,'instruction':'Move door 3000 mm','shape':{'kind':'arrow','points':[{'x':.2,'y':.3},{'x':.4,'y':.5}]},'priority':'high'}
        url='/api/issues/'+i+'/markup'
        self.assertEqual(self.other.patch(url,json=payload).status_code,403)
        with self.emp.websocket_connect(self.url,headers=self.head) as ws:
            self.receive(ws,'hello');self.receive(ws,'snapshot');r=self.ceo.patch(url,json=payload);self.assertEqual(r.status_code,200,r.text);self.assertEqual(r.json()['version'],1);self.assertEqual(self.receive(ws,'changes')['events'][0]['ref'],i);self.assertEqual(r.json()['history'][-1]['kind'],'markup_edited')
        self.assertEqual(self.ceo.patch(url,json=payload).status_code,409)
        self.assertEqual(self.emp.post('/api/issues/'+i+'/transition',json={'version':1,'target':'in_progress'}).status_code,200)
        self.assertEqual(self.ceo.patch(url,json={**payload,'version':2}).status_code,400)
    def test_ws_auth_origin_and_presence_validation(self):
        for c,h in [(self.other,self.head),(self.emp,{'origin':'https://evil.example'}),(TestClient(self.app),self.head)]:
            with self.assertRaises(WebSocketDisconnect):
                with c.websocket_connect(self.url,headers=h):pass
        with self.assertRaises(ValueError):presence({'type':'presence','revision':self.rev,'page':1,'x':float('nan'),'y':.3,'cx':.5,'cy':.5,'zoom':1})
        self.assertEqual(self.emp.get('/api/documents/'+self.doc+'/changes?after=-1').status_code,400)

if __name__=='__main__':unittest.main()
