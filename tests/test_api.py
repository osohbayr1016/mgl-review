import tempfile, unittest, io
from fastapi.testclient import TestClient
from reportlab.pdfgen import canvas
from review.app import create_app

ACCOUNTS={k:{'role':role,'token':('local-test-'+k)*3,'name':k.title()} for k,role in [('ceo','reviewer'),('architect','employee'),('outsider','employee')]}
HEAD={'X-MGL-Review':'1'}
def pdf(text):
    b=io.BytesIO();c=canvas.Canvas(b,pagesize=(600,400));c.drawString(50,100,text);c.rect(50,40,200,80);c.save();return b.getvalue()
def client(app,actor):
    c=TestClient(app,headers=HEAD);r=c.post('/api/login',json={'id':actor,'token':ACCOUNTS[actor]['token']});assert r.status_code==200,r.text;return c

class API(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup);self.app=create_app(self.tmp.name,ACCOUNTS);self.ceo=client(self.app,'ceo');self.emp=client(self.app,'architect');self.other=client(self.app,'outsider')
        r=self.ceo.post('/api/upload?title=Plan&member=architect',content=pdf('Original'));self.assertEqual(r.status_code,200,r.text);self.doc=r.json()['document'];self.rev=r.json()['revision']
    def assign(self):
        r=self.ceo.post(f'/api/documents/{self.doc}/issues',json={'revision':self.rev,'page':1,'assignee':'architect','instruction':'Move door 3000 mm','priority':'high','due':'2026-12-20','shape':{'kind':'arrow','points':[{'x':.2,'y':.4},{'x':.5,'y':.4}]}});self.assertEqual(r.status_code,200,r.text);return r.json()['id']
    def change(self,c,i,target,version,**kw):return c.post(f'/api/issues/{i}/transition',json=dict(target=target,version=version,**kw))
    def test_closed_loop_and_permissions(self):
        i=self.assign();self.assertEqual(self.other.get('/api/issues/'+i).status_code,403);self.assertEqual(self.other.get(f'/api/revisions/{self.rev}/tiles/1/0/0_0.png').status_code,403)
        self.assertEqual(self.emp.get(f'/api/revisions/{self.rev}/original',headers={'Range':'bytes=0-99'}).status_code,206)
        n=self.emp.get('/api/notifications').json();self.assertEqual(n[0]['issue_id'],i);self.assertFalse(n[0]['seen']);self.emp.post('/api/notifications/'+n[0]['key']+'/read');self.assertTrue(self.emp.get('/api/notifications').json()[0]['seen'])
        self.assertEqual(self.change(self.emp,i,'in_progress',0).status_code,200);self.assertEqual(self.change(self.emp,i,'in_progress',0).status_code,409)
        self.assertEqual(self.change(self.emp,i,'pending_approval',1,evidence=self.rev).status_code,400)
        r=self.emp.post('/api/upload?doc='+self.doc,content=pdf('Corrected 1'));self.assertEqual(r.status_code,200,r.text);rev=r.json()['revision']
        self.assertEqual(self.change(self.emp,i,'pending_approval',1,evidence=rev).status_code,200)
        self.assertEqual(self.change(self.emp,i,'approved',2).status_code,403)
        self.assertEqual(self.change(self.ceo,i,'revision_requested',2,reason='Swing wrong').status_code,200)
        self.assertEqual(self.change(self.emp,i,'in_progress',3).status_code,200)
        self.assertEqual(self.change(self.emp,i,'pending_approval',4,evidence=rev).status_code,400)
        rev2=self.emp.post('/api/upload?doc='+self.doc,content=pdf('Corrected 2')).json()['revision'];self.assertEqual(self.change(self.emp,i,'pending_approval',4,evidence=rev2).status_code,200)
        self.assertEqual(self.emp.post('/api/issues/'+i+'/comments',json={'text':'Done now'}).status_code,200)
        r=self.emp.post('/api/issues/'+i+'/attachments?name=evidence.txt',content=b'proof');self.assertEqual(r.status_code,200,r.text);att=r.json()['id'];self.assertEqual(self.ceo.get(f'/api/issues/{i}/attachments/{att}').content,b'proof');self.assertEqual(self.other.get(f'/api/issues/{i}/attachments/{att}').status_code,403)
        self.assertEqual(self.change(self.ceo,i,'approved',5).status_code,200);final=self.ceo.get('/api/issues/'+i).json();self.assertEqual(final['status'],'approved');self.assertEqual(len(final['history']),7);self.assertEqual(len(final['comments']),1);self.assertEqual(len(final['attachments']),1)
    def test_attachment_evidence_and_search(self):
        i=self.assign(); self.assertEqual(self.emp.get(f'/api/revisions/{self.rev}/search?q=original').json()['matches'][0]['page'],1)
        self.assertEqual(self.other.get(f'/api/revisions/{self.rev}/search?q=original').status_code,403)
        self.assertEqual(self.change(self.emp,i,'in_progress',0).status_code,200)
        a=self.ceo.post('/api/issues/'+i+'/attachments?name=reviewer.txt',content=b'reviewer proof').json()['id']
        self.assertEqual(self.change(self.emp,i,'pending_approval',1,attachment=a).status_code,400)
        a=self.emp.post('/api/issues/'+i+'/attachments?name=proof.txt',content=b'corrected').json()['id']
        r=self.change(self.emp,i,'pending_approval',1,attachment=a);self.assertEqual(r.status_code,200,r.text);self.assertEqual(r.json()['evidence_attachment'],a)
        self.assertEqual(self.change(self.ceo,i,'approved',2).status_code,200)
        self.assertEqual(len(self.ceo.get('/api/issues/'+i).json()['activity']),2)
    def test_concurrent_version_conflict(self):
        from concurrent.futures import ThreadPoolExecutor
        i=self.assign()
        def start(_):return self.change(client(self.app,'architect'),i,'in_progress',0).status_code
        with ThreadPoolExecutor(max_workers=2) as pool:codes=list(pool.map(start,range(2)))
        self.assertEqual(sorted(codes),[200,409]);self.assertEqual(len(self.ceo.get('/api/issues/'+i).json()['history']),2)
    def test_anonymous_and_bad_input(self):
        anon=TestClient(self.app,headers=HEAD);self.assertEqual(anon.get('/api/documents').status_code,401);self.assertEqual(self.other.post('/api/upload?doc='+self.doc,content=pdf('Unauthorized')).status_code,403);self.assertEqual(self.ceo.post('/api/upload?title=Invalid',content=b'bad').status_code,400);self.assertEqual(self.ceo.get('/static/assets/manifest.json').status_code,404)

if __name__=='__main__':unittest.main()
