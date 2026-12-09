"""Measure native render time; not a browser or competitor benchmark."""
import argparse, json, math, platform, statistics, time, random, tempfile
from pathlib import Path
import pypdfium2 as pdfium
import fitz
from reportlab.pdfgen import canvas

def fixture(path, complexity=12000, pages=3):
    rng=random.Random(42); c=canvas.Canvas(str(path),pagesize=(1684,1191),pageCompression=1)
    for n in range(pages):
        c.setLineWidth(.3)
        for i in range(complexity):
            x,y=rng.randrange(30,1600),rng.randrange(30,1100)
            c.line(x,y,x+rng.randrange(1,60),y+rng.randrange(1,60))
        for i in range(80):
            c.drawString(30+(i%8)*200,40+(i//8)*100,f'A-{n+1:02d} / {i} / 3000 mm')
        c.showPage()
    c.save()

def sample(engine,path,page,scale):
    t=time.perf_counter()
    if engine=='pdfium':
        doc=pdfium.PdfDocument(path)
        try:
            p=doc[page]; opened=time.perf_counter()
            try:
                b=p.render(scale=scale,draw_annots=True)
                try: size=(b.width,b.height); rendered=time.perf_counter()
                finally: b.close()
            finally: p.close()
        finally: doc.close()
    else:
        with fitz.open(path) as doc:
            p=doc[page]; opened=time.perf_counter(); b=p.get_pixmap(matrix=fitz.Matrix(scale,scale),alpha=False,annots=True)
            size=(b.width,b.height); rendered=time.perf_counter()
    return dict(open_ms=(opened-t)*1000,render_ms=(rendered-opened)*1000,total_ms=(rendered-t)*1000,pixels=size)

def run(path,repeats=5,scale=1):
    if repeats<1 or not 0<scale<=2: raise ValueError('Invalid repeat or scale')
    with pdfium.PdfDocument(path) as d: count=len(d)
    if not count: raise ValueError('Empty PDF')
    results={e:[] for e in ['pdfium','mupdf']}
    for i in range(repeats):
        for e in (['pdfium','mupdf'] if i%2==0 else ['mupdf','pdfium']):
            results[e].append(sample(e,path,0,scale))
    return dict(environment=platform.platform(),file=Path(path).name,bytes=Path(path).stat().st_size,scale=scale,repeats=repeats,scope='native page 1; document reopened each sample; OS cache uncontrolled; no browser, upload, concurrency or end-to-end timings',engines={e:dict(median_total_ms=round(statistics.median(x['total_ms'] for x in v),2),samples=v) for e,v in results.items()})

if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('pdf',nargs='?');p.add_argument('--output',default='benchmarks/native.json');p.add_argument('--repeats',type=int,default=5);a=p.parse_args()
    with tempfile.TemporaryDirectory() as tmp:
        path=Path(a.pdf) if a.pdf else Path(tmp)/'synthetic-vector.pdf'
        if not a.pdf: fixture(path)
        result=run(path,a.repeats)
    dest=Path(a.output);dest.parent.mkdir(parents=True,exist_ok=True);dest.write_text(json.dumps(result,indent=2));print(json.dumps({k:v['median_total_ms'] for k,v in result['engines'].items()}))
