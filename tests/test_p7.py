import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from concurrent.futures import ThreadPoolExecutor
from threading import Event
from fastapi.testclient import TestClient
from review.app import create_app
from review.backup import backup, verify, restore
from review.resources import Renderer, Busy, RenderFailure, StorageBudget, CapacityExceeded, LoginLimit
from test_api import ACCOUNTS, HEAD, client, pdf


class ProductionHardening(unittest.TestCase):
    def test_isolated_worker_timeout_and_recovery(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d); src=root/'doc.pdf'; src.write_bytes(pdf('Worker test'))
            worker=Renderer(concurrency=1,timeout=.001)
            with self.assertRaises(RenderFailure):worker.run('prepare',src,root/'tiles')
            self.assertFalse((root/'tiles/manifest.json').exists())
            worker.timeout=30
            self.assertEqual(worker.run('prepare',src,root/'tiles'),1)
            self.assertEqual(worker.snapshot()['failed'],1)
            self.assertEqual(worker.snapshot()['completed'],1)
            self.assertTrue((root/'tiles/manifest.json').exists())
            worker.run('tile',src,root/'tiles/manifest.json',1,3,0,0)
            self.assertEqual(worker.snapshot()['starts'],2) # timeout + reused worker
            with self.assertRaises(KeyError):worker.run('tile',src,root/'tiles/manifest.json',99,0,0,0)

    def test_queue_backpressure(self):
        entered=Event(); release=Event();worker=Renderer(concurrency=1,queue=0)
        def fake(*a,**kw):
            entered.set(); release.wait(2)
            return {'ok':True,'result':1}
        with patch.object(worker,'_execute',side_effect=fake), ThreadPoolExecutor(max_workers=2) as pool:
            first=pool.submit(worker.run,'prepare','a','b')
            try:
                self.assertTrue(entered.wait(1))
                with self.assertRaises(Busy):worker.run('prepare','a','b')
            finally:release.set()
            self.assertEqual(first.result(),1)
            self.assertEqual(worker.snapshot()['busy'],1)

    def test_storage_reservation_and_cleanup(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);quota=StorageBudget(root,limit=100,minimum_free=0)
            (root/'existing').write_bytes(b'x'*20)
            with quota.reserve(60):
                with self.assertRaises(CapacityExceeded):
                    with quota.reserve(21):pass
            self.assertEqual(quota.reserved,0)
            app=create_app(root/'app',ACCOUNTS,storage_limit=1*1024**2);ceo=client(app,'ceo')
            response=ceo.post('/api/upload?title=Over+budget',content=pdf('Too much'))
            self.assertEqual(response.status_code,507,response.text)
            self.assertEqual(ceo.get('/api/documents').json(),[])
            self.assertFalse((root/'app/revisions').exists())

    def test_auth_request_bounds_and_health(self):
        with tempfile.TemporaryDirectory() as d:
            app=create_app(d,ACCOUNTS);anon=TestClient(app,headers=HEAD);ceo=client(app,'ceo');emp=client(app,'architect')
            self.assertEqual(anon.get('/healthz').json(),{'status':'ok'})
            self.assertEqual(anon.get('/api/ops').status_code,401)
            self.assertEqual(emp.get('/api/ops').status_code,403)
            self.assertIn('renderer',ceo.get('/api/ops').json())
            r=ceo.post('/api/logout',headers={'Origin':'https://evil.example'});self.assertEqual(r.status_code,403);self.assertEqual(r.headers['X-Frame-Options'],'DENY')
            self.assertEqual(ceo.get('/api/me').status_code,200)
            r=anon.post('/api/login',content=b'x'*(257*1024),headers={'Content-Type':'application/json'});self.assertEqual(r.status_code,413)
            r=anon.post('/api/login',content=iter([b'x'*150000,b'y'*150000]),headers={'Content-Type':'application/json'});self.assertEqual(r.status_code,413)
            for _ in range(8):self.assertEqual(anon.post('/api/login',json={'id':'ceo','token':'bad'}).status_code,401)
            r=anon.post('/api/login',json={'id':'ceo','token':ACCOUNTS['ceo']['token']});self.assertEqual(r.status_code,429);self.assertEqual(r.headers['Retry-After'],'60')
            throttle=LoginLimit(attempts=2,window=10,max_clients=1)
            self.assertTrue(throttle.allow('a',0));self.assertTrue(throttle.allow('a',1));self.assertFalse(throttle.allow('a',2));self.assertFalse(throttle.allow('b',2));self.assertTrue(throttle.allow('b',11))

    def test_corrupt_pdf_not_published(self):
        with tempfile.TemporaryDirectory() as d:
            app=create_app(d,ACCOUNTS);ceo=client(app,'ceo')
            response=ceo.post('/api/upload?title=Bad',content=b'%PDF-1.7\nnot a valid PDF')
            self.assertEqual(response.status_code,400,response.text)
            self.assertEqual(ceo.get('/api/documents').json(),[])
            self.assertEqual(list((Path(d)/'revisions').iterdir()),[])
            self.assertEqual(ceo.get('/api/ops').json()['renderer']['failed'],1)
            self.assertEqual(ceo.post('/api/upload?title=Good',content=pdf('Valid')).status_code,200)

    def test_backup_restore_and_tamper_detection(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d); source=root/'source'; snap=root/'snapshot'; dest=root/'restored'
            app=create_app(source,ACCOUNTS);ceo=client(app,'ceo');emp=client(app,'architect')
            original=pdf('Backup original')
            r=ceo.post('/api/upload?title=Plan&member=architect',content=original).json();doc,rev=r['document'],r['revision']
            i=ceo.post(f'/api/documents/{doc}/issues',json={'revision':rev,'page':1,'assignee':'architect','instruction':'Fix door','shape':{'kind':'pin','points':[{'x':.3,'y':.5}]}}).json()['id']
            attachment=emp.post(f'/api/issues/{i}/attachments?name=evidence.txt',content=b'backup evidence').json()['id']
            self.assertEqual(emp.get(f'/api/revisions/{rev}/tiles/1/3/0_0.png').status_code,200)
            old=emp.cookies['review_session']
            self.assertGreater(backup(source,snap),3);self.assertGreater(verify(snap),3)
            restore(snap,dest)
            other=create_app(dest,ACCOUNTS);self.assertEqual(TestClient(other,cookies={'review_session':old}).get('/api/me').status_code,401)
            employee=client(other,'architect');self.assertEqual(employee.get(f'/api/revisions/{rev}/original').content,original)
            self.assertEqual(employee.get(f'/api/issues/{i}/attachments/{attachment}').content,b'backup evidence')
            self.assertEqual(employee.get(f'/api/issues/{i}').json()['instruction'],'Fix door')
            self.assertEqual(employee.get(f'/api/revisions/{rev}/tiles/1/3/0_0.png').status_code,200)
            with self.assertRaises(ValueError):restore(snap,dest)
            with (snap/'revisions'/rev/'original.pdf').open('ab') as f:f.write(b'corrupt')
            with self.assertRaises(ValueError):verify(snap)
            with self.assertRaises(ValueError):restore(snap,root/'bad-restore')
            self.assertFalse((root/'bad-restore').exists())
