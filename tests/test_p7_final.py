import asyncio
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from fastapi.testclient import TestClient
from review.app import create_app
from review.erp import Identity
from review.live import LiveHub
from review.maintenance import prune
from review.resources import LoginLimit, UserStorageBudget, CapacityExceeded
from test_api import ACCOUNTS, client, pdf

class P7Final(unittest.TestCase):
    def test_concurrent_login_failure_budget(self):
        limiter=LoginLimit(attempts=8)
        with ThreadPoolExecutor(max_workers=20) as executor:
            result=list(executor.map(lambda _:limiter.authenticate('ip',lambda:False),range(40)))
        self.assertEqual(result.count(False),8)
        self.assertEqual(result.count(None),32)
        self.assertIsNone(limiter.authenticate('ip',lambda:True))
        self.assertTrue(limiter.authenticate('another',lambda:True))

    def test_user_quota_survives_restart_and_is_independent(self):
        with tempfile.TemporaryDirectory() as d:
            data=pdf('Quota test');limit=len(data)+20
            app=create_app(d,ACCOUNTS,user_storage_limit=limit);ceo=client(app,'ceo');emp=client(app,'architect')
            response=ceo.post('/api/upload?title=Quota&member=architect',content=data);self.assertEqual(response.status_code,200,response.text)
            doc=response.json()['document'];rev=response.json()['revision']
            response=ceo.post('/api/upload?doc='+doc,content=data);self.assertEqual(response.status_code,507,response.text)
            self.assertEqual(emp.post('/api/upload?doc='+doc,content=data).status_code,200)
            issue=ceo.post(f'/api/documents/{doc}/issues',json={'revision':rev,'page':1,'assignee':'architect','instruction':'Fix','shape':{'kind':'pin','points':[{'x':.5,'y':.5}]}}).json()['id']
            self.assertEqual(emp.post(f'/api/issues/{issue}/attachments?name=proof.txt',content=b'x'*21).status_code,507)
            self.assertEqual(emp.post(f'/api/issues/{issue}/attachments?name=proof.txt',content=b'x'*20).status_code,200)
            restarted=create_app(d,ACCOUNTS,user_storage_limit=limit);ceo2=client(restarted,'ceo');emp2=client(restarted,'architect')
            self.assertEqual(ceo2.post('/api/upload?title=Second',content=data).status_code,507)
            self.assertEqual(emp2.post(f'/api/issues/{issue}/attachments?name=more.txt',content=b'x').status_code,507)
            self.assertEqual(len(list((Path(d)/'revisions').iterdir())),2)
            budget=UserStorageBudget(Path(d)/'review.sqlite',limit+10)
            with budget.reserve('architect',10):
                with self.assertRaises(CapacityExceeded):
                    with budget.reserve('architect',1):pass
            self.assertFalse(budget.reserved)

    def test_cache_eviction_regenerates_identically(self):
        with tempfile.TemporaryDirectory() as d:
            app=create_app(d,ACCOUNTS);ceo=client(app,'ceo');data=pdf('Cache test');rev=ceo.post('/api/upload?title=Cache',content=data).json()['revision']
            base=f'/api/revisions/{rev}';tile=base+'/tiles/1/3/0_0.png';preview=base+'/preview/1/320.png'
            original=ceo.get(tile).content;small=ceo.get(preview).content;first=ceo.get(base+'/tiles/1/0/0_0.png').content
            folder=Path(d)/'revisions'/rev/'tiles';fake=folder/'unrelated.png';fake.write_bytes(b'not generated')
            planned=prune(d,0);self.assertEqual(planned['files_selected'],2);self.assertTrue((folder/'1/3/0_0.png').exists())
            result=prune(d,0,apply=True);self.assertEqual(result['files_selected'],2);self.assertFalse((folder/'1/3/0_0.png').exists());self.assertTrue(fake.exists())
            self.assertEqual(ceo.get(base+'/original').content,data);self.assertEqual(ceo.get(base+'/tiles/1/0/0_0.png').content,first)
            self.assertEqual(ceo.get(tile).content,original);self.assertEqual(ceo.get(preview).content,small)

    def test_live_limits_and_release(self):
        hub=LiveHub(max_total=3,max_actor=2,max_room=2)
        def actor(id):return Identity(id,{'name':id},{})
        a,b,c=map(actor,['a','b','c'])
        self.assertTrue(hub.admit('room1','1',a));self.assertTrue(hub.admit('room2','2',a))
        self.assertFalse(hub.admit('room3','3',a));self.assertTrue(hub.admit('room1','3',b))
        self.assertFalse(hub.admit('room3','4',c));hub.release('room2','2');self.assertFalse(hub.admit('room1','4',c))
        self.assertTrue(hub.admit('room3','4',c));hub.release('room1','1');hub.release('room1','3');self.assertNotIn('room1',hub.rooms)

    def test_slow_websocket_write_is_bounded(self):
        class Slow:
            async def send_json(self,data):await asyncio.sleep(1)
        async def check():
            with self.assertRaises(asyncio.TimeoutError):await LiveHub(send_timeout=.01).send(Slow(),{})
        asyncio.run(check())

    def test_local_host_guard(self):
        with tempfile.TemporaryDirectory() as d:
            app=create_app(d,ACCOUNTS,local_hosts_only=True)
            with TestClient(app,base_url='http://127.0.0.1') as c:
                self.assertEqual(c.get('/healthz').status_code,200)
                self.assertEqual(c.get('/healthz',headers={'Host':'evil.example'}).status_code,400)
