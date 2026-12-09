import tempfile, unittest
from test_api import ACCOUNTS, client, pdf, HEAD
from review.app import create_app
from fastapi.testclient import TestClient

class FastWorkflow(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.app=create_app(self.tmp.name,ACCOUNTS)
        self.ceo=client(self.app,'ceo');self.emp=client(self.app,'architect');self.other=client(self.app,'outsider')
        self.doc,self.rev=self.upload('Plan')
    def upload(self,title):
        r=self.ceo.post('/api/upload',params={'title':title,'member':'architect'},content=pdf(title));self.assertEqual(r.status_code,200,r.text);return r.json()['document'],r.json()['revision']
    def assign(self,doc=None,rev=None,priority='normal',due=None):
        r=self.ceo.post(f'/api/documents/{doc or self.doc}/issues',json={'revision':rev or self.rev,'page':1,'assignee':'architect','instruction':'Move door','priority':priority,'due':due,'shape':{'kind':'pin','points':[{'x':.4,'y':.5}]}});self.assertEqual(r.status_code,200,r.text);return r.json()
    def test_workspace_snapshot_exact_revision_and_replay(self):
        i=self.assign();r=self.emp.get(f'/api/documents/{self.doc}/workspace?revision={self.rev}');self.assertEqual(r.status_code,200,r.text);s=r.json()
        self.assertEqual(s['revision'],self.rev);self.assertEqual(s['issues'][0]['id'],i['id']);self.assertEqual(s['manifest']['pages'][0]['page'],1);self.assertIn('architect',s['members'])
        self.assign();events=self.emp.get(f'/api/documents/{self.doc}/changes?after={s["seq"]}').json();self.assertEqual(len(events['events']),1)
        self.assertEqual(self.other.get(f'/api/documents/{self.doc}/workspace').status_code,403)
        self.assertEqual(self.emp.get(f'/api/documents/{self.doc}/workspace?revision=unknown').status_code,404)
        self.assertEqual(self.emp.get('/api/bootstrap').json()['documents'][0]['id'],self.doc)
        self.assertEqual(TestClient(self.app,headers=HEAD).get('/api/bootstrap').status_code,401)
    def test_delta_and_document_scope(self):
        first=self.assign();second=self.assign();url=f'/api/documents/{self.doc}/issue-delta'
        r=self.emp.get(url,params=[('id',first['id']),('id',first['id'])]);self.assertEqual(r.json(),[first]);self.assertEqual(self.other.get(url,params={'id':first['id']}).status_code,403)
        self.assertEqual(self.emp.get(url,params={'id':'bad'}).status_code,400)
        doc,rev=self.upload('Another');cross=self.assign(doc,rev);self.assertEqual(self.emp.get(url,params={'id':cross['id']}).status_code,403)
        self.emp.post(f'/api/issues/{second["id"]}/comments',json={'text':'New'});r=self.emp.get(url,params={'id':second['id']});self.assertEqual(r.json()[0]['comments'][0]['text'],'New')
    def test_work_queue_role_and_priority(self):
        low=self.assign(priority='low');urgent=self.assign(priority='urgent');doc,rev=self.upload('Another');high=self.assign(doc,rev,'high')
        self.assertEqual([x['id'] for x in self.emp.get('/api/my-work').json()],[urgent['id'],high['id'],low['id']]);self.assertEqual(self.ceo.get('/api/my-work').json(),[]);self.assertEqual(self.other.get('/api/my-work').json(),[])
        path=f'/api/issues/{urgent["id"]}';self.assertEqual(self.emp.post(path+'/transition',json={'version':0,'target':'in_progress'}).status_code,200)
        a=self.emp.post(path+'/attachments?name=proof.txt',content=b'proof').json()['id'];self.assertEqual(self.emp.post(path+'/transition',json={'version':1,'target':'pending_approval','attachment':a}).status_code,200)
        self.assertEqual([x['id'] for x in self.ceo.get('/api/my-work').json()],[urgent['id']]);self.assertNotIn(urgent['id'],[x['id'] for x in self.emp.get('/api/my-work').json()]);self.assertEqual(self.ceo.post(path+'/transition',json={'version':2,'target':'approved'}).status_code,200);self.assertEqual(self.ceo.get('/api/my-work').json(),[])
