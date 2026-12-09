"""Compare full document reconciliation with changed-issue reconciliation, local ASGI."""
import argparse, io, json, statistics, tempfile, time
from pathlib import Path
from fastapi.testclient import TestClient
from reportlab.pdfgen import canvas
from review.app import create_app
from review.service import ReviewService
from review.erp import Identity

def run(count=500,repeats=20):
    accounts={'ceo':{'role':'reviewer','token':'synthetic-ceo-token-12345','name':'CEO'},'employee':{'role':'employee','token':'synthetic-employee-token-12345','name':'Employee'}}
    with tempfile.TemporaryDirectory() as root:
        app=create_app(root,accounts)
        with TestClient(app,headers={'X-MGL-Review':'1'}) as c:
            c.post('/api/login',json={'id':'ceo','token':accounts['ceo']['token']}).raise_for_status()
            b=io.BytesIO();p=canvas.Canvas(b,pagesize=(600,400));p.drawString(40,100,'Synthetic workflow benchmark');p.save()
            u=c.post('/api/upload?title=Benchmark&member=employee',content=b.getvalue());u.raise_for_status();doc,rev=u.json()['document'],u.json()['revision']
            with __import__('contextlib').closing(ReviewService(Path(root)/'review.sqlite',initialize=False)) as s:
                for i in range(count):
                    issue=s.assign(doc,rev,1,'ceo','employee',f'Correction {i}: check location and alignment of door',{'kind':'pin','points':[{'x':.5,'y':.5}]},'normal',None)
                    for j in range(3):s.comment(issue['id'],'employee',f'Comment {j}: review the corrected dimension and confirm alignment.')
                ref=issue['id']
            base=f'/api/documents/{doc}'; urls={'full':base+'/issues','delta':base+'/issue-delta?id='+ref}
            rows={k:[] for k in urls};sizes={}
            for path in urls.values():c.get(path).raise_for_status()
            for i in range(repeats):
                for key in (list(urls) if i%2==0 else list(reversed(urls))):
                    start=time.perf_counter();r=c.get(urls[key]);r.raise_for_status();r.json();rows[key].append((time.perf_counter()-start)*1000);sizes[key]=len(r.content)
            return {'scope':'local ASGI TestClient, warm SQLite and OS caches, synthetic one-page drawing, 3 comments per issue, HTTP response + JSON decode, no WAN/browser/ERP','issues':count,'repeats':repeats,'results':{k:{'median_ms':round(statistics.median(v),3),'response_bytes':sizes[k],'samples_ms':[round(x,3) for x in v]} for k,v in rows.items()}}
if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('--issues',type=int,default=500);p.add_argument('--repeats',type=int,default=20);p.add_argument('--output',default='benchmarks/workflow.json');a=p.parse_args()
    if not 1<=a.issues<=10000 or not 1<=a.repeats<=200:p.error('invalid sample size')
    result=run(a.issues,a.repeats);Path(a.output).write_text(json.dumps(result,indent=2)+'\n');print(json.dumps(result,indent=2))
