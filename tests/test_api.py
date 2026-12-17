import tempfile, unittest, io
from pathlib import Path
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
    def test_pdf_versions_follow_publication_and_keep_each_prepared_sheet_set(self):
        path=f'/api/documents/{self.doc}'
        version=lambda:self.ceo.get('/api/documents').json()[0]['pdf_version']
        first=self.ceo.get(f'/api/revisions/{self.rev}/original').content
        self.assertEqual(version(),1)
        issue=self.assign()
        self.assertEqual(self.ceo.post('/api/upload?doc='+self.doc,content=b'bad').status_code,400)
        self.assertEqual(version(),1)
        out=io.BytesIO()
        drawing=canvas.Canvas(out,pagesize=(450,700))
        for label in ['Updated','Extra']:
            drawing.drawString(40,60,label)
            drawing.showPage()
        drawing.save()
        second=self.ceo.post('/api/upload?doc='+self.doc,content=out.getvalue()).json()
        self.assertEqual((second['document'],second['pages'],version()),(self.doc,2,2))
        latest=self.emp.get(path+'/workspace').json()
        self.assertEqual(latest['revision'],second['revision'])
        self.assertEqual(len(latest['manifest']['pages']),2)
        self.assertEqual(latest['issues'][0]['revision_id'],self.rev)
        self.assertEqual(latest['issues'][0]['id'],issue)
        third=self.emp.post('/api/upload?doc='+self.doc,content=pdf('Final')).json()
        self.assertEqual(version(),3)
        rows=self.ceo.get(path+'/revisions').json()
        self.assertEqual([(r['id'],r['pdf_version']) for r in rows],[(third['revision'],3),(second['revision'],2),(self.rev,1)])
        self.assertEqual(self.ceo.get(f'/api/revisions/{self.rev}/original').content,first)
        self.assertEqual(self.ceo.get('/api/revisions/'+second['revision']+'/original').content,out.getvalue())
        self.assertEqual(len(self.emp.get(path+'/workspace?revision='+self.rev).json()['manifest']['pages']),1)
        self.assertEqual(len(self.emp.get('/api/documents').json()),1)
    def test_drawing_member_can_assign_a_new_markup(self):
        shape={'kind':'pin','points':[{'x':.2,'y':.4}]}
        payload={'page':1,'instruction':'Check notes','assignee':'outsider','shape':shape}
        def assign(client,doc,revision,**fields):
            return client.post(f'/api/documents/{doc}/issues',json={**payload,'revision':revision,**fields})
        self.assertEqual(assign(self.emp,self.doc,self.rev).status_code,403)
        self.assertEqual(assign(self.other,self.doc,self.rev,assignee='architect').status_code,403)
        shared=self.ceo.post('/api/upload?title=Shared&member=architect&member=outsider',content=pdf('Shared')).json()
        saved=assign(self.emp,shared['document'],shared['revision'],reviewer='architect')
        self.assertEqual(saved.status_code,200,saved.text)
        issue=saved.json()
        self.assertEqual([issue['assignee'],issue['reviewer'],issue['history'][0]['actor']],['outsider','ceo','architect'])
        patch={'version':0,'instruction':'Updated notes','shape':shape}
        self.assertEqual(self.other.patch('/api/issues/'+issue['id']+'/markup',json=patch).status_code,200)
        self.assertEqual(self.change(self.other,issue['id'],'pending_approval',1,note='Updated notes').status_code,200)
        self.assertEqual(self.change(self.other,issue['id'],'approved',2).status_code,403)
        self.assertEqual(self.change(self.ceo,issue['id'],'approved',2).status_code,200)
    def test_assignee_can_edit_active_markup(self):
        issue=self.assign()
        path='/api/issues/'+issue
        shape={'kind':'cloud','points':[{'x':.2,'y':.4},{'x':.5,'y':.6}]}
        def edit(actor,version):
            return actor.patch(path+'/markup',json={'version':version,'instruction':'Adjusted door markup',
                'shape':shape,'priority':'urgent','due':None})
        self.assertEqual(edit(self.other,0).status_code,403)
        self.assertEqual(self.change(self.emp,issue,'in_progress',0).status_code,200)
        self.assertEqual(edit(self.emp,0).status_code,409)
        result=edit(self.emp,1)
        self.assertEqual(result.status_code,200,result.text)
        updated=result.json()
        self.assertEqual(updated['shape'],shape)
        self.assertEqual([updated[k] for k in ('instruction','priority','due','assignee','status','version')],
            ['Adjusted door markup','high','2026-12-20','architect','in_progress',2])
        self.assertEqual(updated['history'][-1]['actor'],'architect')
        self.assertEqual(self.emp.request('DELETE',path+'/markup',json={'version':2}).status_code,403)
        self.assertEqual(self.change(self.emp,issue,'pending_approval',2,note='Adjusted door markup').status_code,200)
        self.assertEqual(edit(self.emp,3).status_code,400)
        self.assertEqual(self.change(self.emp,issue,'approved',3).status_code,403)
    def test_correction_numbers_survive_deletion_and_are_document_scoped(self):
        from concurrent.futures import ThreadPoolExecutor
        from pypdf import PdfReader
        with ThreadPoolExecutor(max_workers=2) as pool:
            ids=list(pool.map(lambda _:self.assign(),range(2)))
        route=f'/api/documents/{self.doc}/issues'
        items=self.emp.get(route).json()
        self.assertCountEqual([i['id'] for i in items],ids)
        self.assertEqual([i['correction_number'] for i in items],[1,2])
        self.assertEqual(self.ceo.request('DELETE','/api/issues/'+items[-1]['id']+'/markup',json={'version':0}).status_code,200)
        third=self.assign()
        self.assertEqual(self.change(self.emp,third,'in_progress',0).json()['correction_number'],3)
        self.assertEqual(self.ceo.get('/api/notifications?details=1').json()[0]['correction_number'],3)
        self.assertEqual(sorted(i['correction_number'] for i in self.emp.get('/api/my-work').json()),[1,3])
        page=PdfReader(io.BytesIO(self.emp.get(f'/api/revisions/{self.rev}/export').content)).pages[0]
        self.assertIn('03',page.extract_text())
        self.assertTrue(page['/Annots'][-1].get_object()['/Contents'].startswith('03 |'))
        other=self.ceo.post('/api/upload?title=Other&member=architect',content=pdf('Other')).json()
        self.doc,self.rev=other['document'],other['revision']
        self.assertEqual(self.emp.get('/api/issues/'+self.assign()).json()['correction_number'],1)
    def test_screenshot_reply(self):
        import base64
        from PIL import Image
        def jpeg(width):
            data=io.BytesIO()
            Image.new('RGB',(width,32),'red').save(data,format='JPEG')
            return base64.b64encode(data.getvalue()).decode()
        path='/api/issues/'+self.assign()
        post=path+'/screenshots'
        body={'screenshot':jpeg(1600),'text':'@Ceo шалгана уу','mentions':[{'id':'ceo','start':0}]}
        self.assertEqual(self.other.post(post,json=body).status_code,403)
        for change in [{'screenshot':'AAAA'},{'screenshot':jpeg(1601)},{'mentions':[{'id':'outsider','start':0}]}]:
            self.assertEqual(self.emp.post(post,json={**body,**change}).status_code,400)
        self.assertFalse(list((Path(self.tmp.name)/'attachments').glob('*')))
        self.assertEqual(self.emp.post(post,json={'screenshot':'a'*(769*1024)}).status_code,413)
        response=self.emp.post(post,json=body)
        self.assertEqual(response.status_code,200,response.text)
        issue=response.json()
        self.assertEqual((issue['version'],issue['status']),(0,'open'))
        comment,=issue['comments']
        self.assertEqual(comment['mentions'][0]['id'],'ceo')
        self.assertEqual(issue['attachments'][0]['id'],comment['screenshot'])
        self.assertEqual(self.ceo.get(f'/api/documents/{self.doc}/issues').json()[0]['comments'],[comment])
        url=path+'/attachments/'+comment['screenshot']+'?inline'
        image=self.ceo.get(url)
        self.assertEqual(image.headers['content-type'],'image/jpeg')
        self.assertEqual(image.content,base64.b64decode(body['screenshot']))
        self.assertEqual(self.other.get(url).status_code,403)
        self.assertEqual(self.emp.post(post,json={'screenshot':jpeg(64)}).json()['comments'][-1]['text'],'')
        ordinary=self.emp.post(path+'/attachments?name=Screenshot.jpg',content=b'not an image').json()['id']
        self.assertEqual(self.ceo.get(path+'/attachments/'+ordinary+'?inline').headers['content-type'],'application/octet-stream')
        change=path+'/comments/'+comment['id']
        edited=self.emp.patch(change,json={'text':'','version':0}).json()['comments'][0]
        self.assertEqual((edited['text'],edited['screenshot']),('',comment['screenshot']))
        remaining=self.emp.request('DELETE',change,json={'version':1}).json()
        self.assertEqual(len(remaining['attachments']),2)
        self.assertEqual(self.ceo.get(url).status_code,404)
        self.assertEqual(self.ceo.get(url.split('?')[0]).status_code,404)
        self.assertEqual(self.change(self.emp,issue['id'],'in_progress',0).status_code,200)
        self.assertEqual(self.change(self.emp,issue['id'],'pending_approval',1,attachment=comment['id']).status_code,400)
        proof=remaining['comments'][0]['screenshot']
        self.assertEqual(self.change(self.emp,issue['id'],'pending_approval',1,attachment=proof).status_code,200)
        self.assertEqual(self.emp.request('DELETE',path+'/comments/'+proof,json={'version':0}).json()['comments'],[])
        self.assertEqual(self.ceo.get(path+'/attachments/'+proof).status_code,200)

    def test_comment_author_changes_without_changing_workflow(self):
        issue=self.assign()
        path='/api/issues/'+issue
        doc=f'/api/documents/{self.doc}'
        original=self.emp.post(path+'/comments',json={'text':'Before'}).json()
        comment=original['comments'][0]
        route=path+'/comments/'+comment['id']
        self.assertEqual(comment['version'],0)
        other='/api/issues/'+self.assign()+'/comments/'+comment['id']
        cursor=self.ceo.get(doc+'/changes').json()['seq']
        body=dict(text='🚪 @Ceo шалгана уу',version=0,mentions=[dict(id='ceo',start=3)])
        for actor in (self.other,self.ceo):
            for method in ('PATCH','DELETE'):
                self.assertEqual(actor.request(method,route,json=body).status_code,403)
        self.assertEqual(self.emp.patch(other,json=body).status_code,404)
        self.assertEqual(self.emp.patch(route,json=dict(text=' ',version=0)).status_code,400)
        self.assertEqual(self.emp.patch(route,json={**body,'text':'No name'}).status_code,400)
        edited=self.emp.patch(route,json=body).json()
        self.assertEqual(edited['history'],original['history'])
        reply=edited['comments'][0]
        self.assertEqual((reply['id'],reply['created'],reply['version']),(comment['id'],comment['created'],1))
        self.assertTrue(reply['edited_at'])
        notice,=self.ceo.get('/api/notifications?details=1').json()
        self.assertEqual(notice['message'],body['text'])
        self.ceo.post('/api/notifications/'+notice['key']+'/read')
        for method in ('PATCH','DELETE'):
            self.assertEqual(self.emp.request(method,route,json=body).status_code,409)
        self.assertEqual(self.emp.patch(route,json={**body,'version':1,'text':body['text']+'!'}).status_code,200)
        self.assertTrue(self.ceo.get('/api/notifications').json()[0]['seen'])
        self.assertEqual(self.emp.request('DELETE',route,json={'version':2}).json()['comments'],[])
        self.assertEqual(self.emp.patch(route,json={**body,'version':3}).status_code,404)
        self.assertFalse(self.ceo.get('/api/notifications').json())
        self.assertFalse(self.ceo.get(doc+'/issues').json()[0]['comments'])
        self.assertEqual(self.ceo.get(path).json()['version'],0)
        events=self.ceo.get(doc+'/changes?after='+str(cursor)).json()['events']
        self.assertEqual([(e['kind'],e['ref']) for e in events],[('comment',issue)]*3)

    def test_mentions_in_comments(self):
        issue=self.assign()
        path='/api/issues/'+issue
        members=f'/api/documents/{self.doc}/mentionable'
        self.assertEqual(self.emp.get(members).json(),[{'id':'ceo','name':'Ceo'}])
        self.assertEqual(self.other.get(members).status_code,403)
        def send(text,refs):
            return self.emp.post(path+'/comments',json={'text':text,'mentions':refs})
        for recipient,name in [('outsider','Outsider'),('architect','Architect'),('ceo','Ceox')]:
            self.assertGreaterEqual(send('@'+name,[dict(id=recipient,start=0)]).status_code,400)
        self.assertFalse(self.ceo.get(path).json()['comments'])
        result=send('🚪 @Ceo, @Ceo?', [dict(id='ceo',start=3),dict(id='ceo',start=9)]).json()
        self.assertEqual(result['version'],0)
        comment=result['comments'][0]
        self.assertEqual([r['end'] for r in comment['mentions']],[7,13])
        self.assertEqual(self.ceo.get(f'/api/documents/{self.doc}/issues').json()[0]['comments'],[comment])
        inbox=self.ceo.get('/api/notifications?details=1').json()
        self.assertEqual(len(inbox),1)
        notice=inbox[0]
        self.assertEqual((notice['kind'],notice['message'],notice['comment_id']),('mention',comment['text'],comment['id']))
        read='/api/notifications/'+notice['key']+'/read'
        self.emp.post(read)
        self.assertFalse(self.ceo.get('/api/notifications').json()[0]['seen'])
        self.ceo.post(read)
        self.assertTrue(self.ceo.get('/api/notifications').json()[0]['seen'])
    def test_pdf_pick_permissions_and_bounds(self):
        path=f'/api/revisions/{self.rev}/pick/1?x=0.1&y=0.74&tolerance=3'
        self.assertEqual(self.other.get(path).status_code,403)
        self.assertEqual(self.emp.get(path).json()['label'],'PDF text · bounds')
        self.assertEqual(self.emp.get(path.replace('0.1&','0.3&')).json()['label'],'PDF path · bounds')
        self.assertIsNone(self.emp.get(path.replace('0.1&','0.9&')).json())
        self.assertEqual(self.emp.get(path.replace('0.1&','1.9&')).status_code,400)
        self.assertEqual(self.emp.get(path.replace('pick/1','pick/2')).status_code,404)
        self.assertEqual(self.emp.get('/static/revit-pick.mjs').status_code,200)
        self.assertEqual(self.emp.get('/static/revit-bridge.mjs').status_code,200)

    def test_sheet_reviews(self):
        path=f'/api/revisions/{self.rev}/reviews'
        def put(c,status,version,**kwargs):
            return c.put(path,json=dict(page=1,status=status,version=version,**kwargs))
        self.assertEqual(put(self.other,'reviewing',0).status_code,403)
        self.assertEqual(put(self.emp,'clear',0).status_code,409)
        self.assertEqual(put(self.emp,'reviewing',0,actor='ceo').json()['actor'],'architect')
        self.assertEqual(put(self.ceo,'clear',1).status_code,409)
        self.assertEqual(put(self.emp,'issues',1,note='Хэмжээс').status_code,200)
        self.assertEqual(self.ceo.get('/api/documents').json()[0]['review']['issues'],1)
        self.assertEqual(put(self.emp,'reviewing',2).status_code,200)
        self.assertEqual(put(self.emp,'clear',1).status_code,409)
        self.assertEqual(put(self.emp,'clear',3,note='Зөв').status_code,200)
        self.assertEqual(self.ceo.get(path).json()[0]['note'],'Зөв')
        self.assertEqual(self.ceo.get(path+'?page=1&before=3').json()[0]['note'],'Хэмжээс')
        leaders=self.ceo.get('/api/reviewers').json()
        self.assertEqual([(s['name'],s['completed'],s['clear']) for s in leaders],[('Architect',1,1)])
        self.assertEqual(self.other.get('/api/reviewers').json(),[])
        self.assertEqual(self.ceo.get('/api/documents').json()[0]['review']['clear'],1)
        self.assertEqual(self.ceo.get('/static/sheet-reviews.mjs').status_code,200)

    def test_split_view_reference_access(self):
        self.assertEqual(self.emp.get('/static/split-view.mjs').status_code,200)
        second=self.ceo.post('/api/upload?title=Detail&member=architect',content=pdf('Detail')).json()
        path=f"/api/documents/{second['document']}/revisions"
        self.assertEqual(self.emp.get(path).json()[0]['id'],second['revision'])
        self.assertEqual(self.other.get(path).status_code,403)
        for rev in [self.rev,second['revision']]:
            for resource in ['manifest','preview/1/1200.png']:
                url=f'/api/revisions/{rev}/{resource}'
                self.assertEqual(self.emp.get(url).status_code,200)
                self.assertEqual(self.other.get(url).status_code,403)

    def test_revision_and_markup_reactions(self):
        issue=self.assign()
        path=f'/api/revisions/{self.rev}/reactions'
        def react(client,target,emoji,version=0):
            return client.put(path,json=dict(target=target,emoji=emoji,version=version))
        self.assertEqual(react(self.other,'','❤️').status_code,403)
        self.assertEqual(react(self.emp,'','Not emoji').status_code,400)
        self.assertEqual(react(self.ceo,'','😠').status_code,200)
        self.assertEqual(react(self.ceo,'','❤️').status_code,409)
        self.assertEqual(react(self.ceo,'','❤️',1).status_code,200)
        self.assertEqual(react(self.emp,issue,'👩🏽‍💻').status_code,200)
        rows=self.ceo.get(path).json()
        self.assertEqual([(r['emoji'],r['version']) for r in rows],[('❤️',2),('👩🏽‍💻',1)])
        self.assertEqual(react(self.emp,issue,'',1).status_code,200)
        self.assertEqual(self.ceo.get('/api/issues/'+issue).json()['version'],0)
        new=self.emp.post(f'/api/documents/{self.doc}/markups',json={
            'revision':self.rev,'page':1,'shape':{'kind':'pin','points':[{'x':.3,'y':.4}]}})
        self.assertEqual(new.status_code,200,new.text)
        mark=new.json()['id']
        self.assertEqual(react(self.ceo,mark,'❤️').status_code,200)
        self.assertIn(mark,[r['target'] for r in self.emp.get(path).json()])
        self.assertEqual(self.emp.request('DELETE','/api/markups/'+mark,json={'version':0}).status_code,200)
        self.assertNotIn(mark,[r['target'] for r in self.emp.get(path).json()])
    def test_text_completion_stays_in_work_history(self):
        issue=self.assign()
        path='/api/issues/'+issue
        reply=self.emp.post(path+'/comments',json={'text':'Do we need to keep the swing?'})
        self.assertEqual(reply.status_code,200)
        self.assertEqual(self.change(self.emp,issue,'pending_approval',0).status_code,400)
        result=self.change(self.emp,issue,'pending_approval',0,note='Moved the door and kept the swing.')
        self.assertEqual(result.status_code,200,result.text)
        self.assertEqual(result.json()['history'][-1]['note'],'Moved the door and kept the swing.')
        inbox=self.ceo.get('/api/notifications?details=1').json()
        self.assertEqual(inbox[0]['note'],'Moved the door and kept the swing.')
        self.assertEqual(inbox[0]['instruction'],'Move door 3000 mm')
        self.assertEqual(self.emp.get('/api/my-work').json(),[])
        self.assertEqual(self.emp.get('/api/my-work?history=1').json()[0]['status'],'pending_approval')
        self.assertEqual(self.change(self.emp,issue,'approved',1).status_code,403)
        self.assertEqual(self.change(self.ceo,issue,'approved',1).status_code,200)
        self.assertEqual(self.emp.get('/api/my-work?history=1').json()[0]['status'],'approved')

    def test_delete_pdf_requires_current_owner_and_revokes_the_whole_drawing(self):
        path='/api/documents/'+self.doc
        version=lambda:self.ceo.get('/api/documents').json()[0]['version']
        remove=lambda actor,v:actor.request('DELETE',path,json={'version':v})
        before=version()
        issue=self.assign()
        self.assertEqual(remove(self.emp,version()).status_code,403)
        self.assertEqual(remove(self.ceo,before).status_code,409)
        self.assertEqual(remove(self.ceo,version()).status_code,200)
        for actor in (self.emp,self.ceo):
            for route in ('/api/documents','/api/my-work','/api/notifications'):
                self.assertEqual(actor.get(route).json(),[])
            for route in (path+'/workspace','/api/issues/'+issue,'/api/revisions/'+self.rev+'/original'):
                self.assertEqual(actor.get(route).status_code,403)
        self.assertEqual(self.emp.post('/api/issues/'+issue+'/comments',json={'text':'Late'}).status_code,403)
        self.assertTrue((Path(self.tmp.name)/'revisions'/self.rev/'original.pdf').is_file())

    def test_revit_target_version_access_and_history(self):
        issue=self.assign()
        path='/api/issues/'+issue
        uid='12345678-1234-abcd-aaaa-1234567890ab-'
        target=dict(model='f'*64,view=uid+'00000001',element=uid+'0000000000000002')
        sync='/api/revit/corrections'
        self.assertEqual(self.ceo.get(sync).json()['items'],[])
        self.assertEqual(self.emp.get(sync).json()['items'][0]['mine'],1)
        self.assertEqual(self.emp.get(sync+'?after=foo').status_code,400)
        link=lambda actor,v,t:actor.put(path+'/revit',json={'version':v,'target':t})
        self.assertEqual(link(self.other,0,target).status_code,403)
        self.assertEqual(link(self.ceo,0,dict(target,view='file:///bad')).status_code,400)
        self.assertEqual(link(self.emp,0,target).json()['revit'],target)
        self.assertEqual(self.other.get(sync).json()['items'],[])
        self.assertEqual(self.ceo.get(sync).json()['items'][0]['revit'],target)
        self.assertEqual(self.emp.get(sync+'?after='+issue).json()['items'],[])
        self.assertEqual(link(self.ceo,0,None).status_code,409)
        snapshot=self.ceo.get(f'/api/documents/{self.doc}/workspace').json()
        self.assertEqual(snapshot['issues'][0]['revit'],target)
        self.assertEqual(self.change(self.emp,issue,'in_progress',1).json()['revit'],target)
        result=link(self.ceo,2,None).json()
        self.assertIsNone(result['revit'])
        self.assertEqual(result['history'][-1]['kind'],'revit_unlinked')
        self.assertEqual(self.emp.get(sync).json()['items'][0]['unlinked'],1)
        self.assertEqual(self.ceo.get(sync).json()['items'],[])
        self.assertEqual(result['history'][-1]['previous'],target)

    def test_delete_markup_keeps_audit_and_replays_removal(self):
        issue=self.assign()
        path='/api/issues/'+issue
        self.assertEqual(self.emp.request('DELETE',path+'/markup',json={'version':0}).status_code,403)
        self.assertEqual(self.ceo.request('DELETE',path+'/markup',json={'version':1}).status_code,409)
        result=self.ceo.request('DELETE',path+'/markup',json={'version':0})
        self.assertEqual(result.status_code,200,result.text)
        deleted=result.json()
        self.assertTrue(deleted['deleted_at'])
        self.assertEqual(self.emp.get(path).status_code,404)
        self.assertEqual(self.emp.get('/api/my-work').json(),[])
        self.assertEqual(self.ceo.get(f'/api/documents/{self.doc}/issues').json(),[])
        self.assertEqual(self.emp.get(f'/api/documents/{self.doc}/issue-delta?id={issue}').json(),[deleted])

    def test_closed_loop_and_permissions(self):
        i=self.assign();self.assertEqual(self.other.get('/api/issues/'+i).status_code,403);self.assertEqual(self.other.get(f'/api/revisions/{self.rev}/tiles/1/0/0_0.png').status_code,403)
        self.assertEqual(self.emp.get(f'/api/revisions/{self.rev}/original',headers={'Range':'bytes=0-99'}).status_code,206)
        n=self.emp.get('/api/notifications?details=1').json()[0]
        self.assertEqual(n['issue_id'],i)
        self.assertEqual((n['instruction'],n['title'],n['page']),('Move door 3000 mm','Plan',1))
        self.assertEqual(self.other.get('/api/notifications?details=1').json(),[])
        self.assertFalse(n['seen'])
        self.emp.post('/api/notifications/'+n['key']+'/read')
        self.assertTrue(self.emp.get('/api/notifications').json()[0]['seen'])
        self.assertEqual(self.change(self.emp,i,'in_progress',0).status_code,200);self.assertEqual(self.change(self.emp,i,'in_progress',0).status_code,409)
        self.assertEqual(self.change(self.emp,i,'pending_approval',1,evidence=self.rev).status_code,400)
        r=self.emp.post('/api/upload?doc='+self.doc,content=pdf('Corrected 1'));self.assertEqual(r.status_code,200,r.text);rev=r.json()['revision']
        self.assertEqual(self.change(self.emp,i,'pending_approval',1,evidence=rev).status_code,200)
        self.assertEqual(self.change(self.emp,i,'approved',2).status_code,403)
        self.assertEqual(self.change(self.ceo,i,'revision_requested',2,reason='Swing wrong').status_code,200)
        self.assertEqual(self.emp.get('/api/notifications?details=1').json()[0]['reason'],'Swing wrong')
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
