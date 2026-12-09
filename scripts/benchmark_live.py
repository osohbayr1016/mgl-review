"""Synthetic loopback fan-out benchmark, not production/browser latency."""
import argparse, asyncio, io, json, os, socket, statistics, subprocess, sys, tempfile, time
from pathlib import Path
import httpx, websockets
from reportlab.pdfgen import canvas

async def run(count,rounds):
    with tempfile.TemporaryDirectory() as directory:
        root=Path(directory);accounts={'ceo':{'role':'reviewer','name':'CEO','token':'local-ceo-benchmark-only-123'}}
        accounts.update({f'employee-{n}':{'role':'employee','name':f'Employee {n}','token':f'local-employee-benchmark-{n}-secret'} for n in range(count)})
        config=root/'accounts.json';config.write_text(json.dumps(accounts));pdf=io.BytesIO();c=canvas.Canvas(pdf,pagesize=(600,400));c.drawString(50,100,'Synthetic benchmark');c.save()
        with socket.socket() as s:s.bind(('127.0.0.1',0));port=s.getsockname()[1]
        origin=f'http://127.0.0.1:{port}';env=dict(os.environ,MGL_REVIEW_ACCOUNTS=str(config),MGL_REVIEW_DATA=str(root/'data'))
        proc=subprocess.Popen([sys.executable,'-m','uvicorn','review.app:factory','--factory','--host','127.0.0.1','--port',str(port),'--log-level','warning'],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        connections=[]
        try:
            async with httpx.AsyncClient(base_url=origin,headers={'X-MGL-Review':'1'},timeout=20,trust_env=False) as h:
                for _ in range(100):
                    try:
                        if (await h.get('/api/auth/config')).status_code==200:break
                    except httpx.HTTPError:pass
                    await asyncio.sleep(.1)
                else:raise RuntimeError('Loopback server unavailable')
                r=await h.post('/api/login',json={'id':'ceo','token':accounts['ceo']['token']});r.raise_for_status()
                r=await h.post('/api/upload',params=[('title','Benchmark')]+[('member',f'employee-{n}') for n in range(count)],content=pdf.getvalue());r.raise_for_status();doc,rev=r.json()['document'],r.json()['revision'];url=f'ws://127.0.0.1:{port}/api/documents/{doc}/live'
                async def connect(n):
                    async with httpx.AsyncClient(base_url=origin,headers={'X-MGL-Review':'1'},timeout=20,trust_env=False) as employee:
                        login=await employee.post('/api/login',json={'id':f'employee-{n}','token':accounts[f'employee-{n}']['token']});login.raise_for_status();token=employee.cookies['review_session']
                    w=await websockets.connect(url,origin=origin,additional_headers={'Cookie':'review_session='+token},open_timeout=20,proxy=None,max_queue=256);connections.append(w)
                    while True:
                        m=json.loads(await w.recv())
                        if m['type']=='snapshot':return w
                await asyncio.wait_for(asyncio.gather(*(connect(n) for n in range(count))),30)
                all_samples=[];round_results=[]
                for n in range(rounds):
                    start=time.perf_counter()
                    async def receive(w):
                        while True:
                            m=json.loads(await w.recv())
                            if m['type']=='changes':return (time.perf_counter()-start)*1000
                    pending=[asyncio.create_task(receive(w)) for w in connections]
                    r=await h.post(f'/api/documents/{doc}/issues',json={'revision':rev,'page':1,'assignee':'employee-0','instruction':f'Benchmark {n}','shape':{'kind':'pin','points':[{'x':.5,'y':.5}]}});r.raise_for_status()
                    samples=await asyncio.wait_for(asyncio.gather(*pending),20);all_samples.extend(samples);round_results.append({'median_ms':round(statistics.median(samples),2),'max_ms':round(max(samples),2)})
                samples=sorted(all_samples);p95=samples[max(0,__import__('math').ceil(.95*len(samples))-1)]
                return {'scope':'single process, loopback, synthetic one-page drawing; distinct authenticated clients; HTTP assignment request start to WebSocket change-journal message; excludes browser reconciliation/rendering, ERP, WAN, presence traffic and production Cloudflare','clients':count,'rounds':rounds,'deliveries':len(samples),'median_ms':round(statistics.median(samples),2),'p95_ms':round(p95,2),'max_ms':round(max(samples),2),'round_results':round_results}
        finally:
            await asyncio.gather(*(w.close() for w in connections),return_exceptions=True);proc.terminate();proc.wait(timeout=10)

if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('--clients',type=int,default=100);p.add_argument('--rounds',type=int,default=5);p.add_argument('--output',default='benchmarks/live.json');a=p.parse_args()
    if not 1<=a.clients<=128 or not 1<=a.rounds<=100:p.error('clients 1–128, rounds 1–100')
    result=asyncio.run(run(a.clients,a.rounds));Path(a.output).write_text(json.dumps(result,indent=2)+'\n');print(json.dumps(result,indent=2))
