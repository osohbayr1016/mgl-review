"""Compare eager preprocessing with preview-first publication on identical input."""
import argparse, importlib.util, json, statistics, sys, tempfile, time
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from engine.benchmark import fixture
from engine.tiles import prepare,tile_path

def timed(fn):
    start=time.perf_counter(); result=fn();return result,round((time.perf_counter()-start)*1000,2)
def sizes(root):
    paths=list(root.rglob('*.png'));return {'png_count':len(paths),'png_bytes':sum(p.stat().st_size for p in paths)}
def run(pages,repeats,baseline_path=None):
    baseline=prepare
    if baseline_path:
        spec=importlib.util.spec_from_file_location('baseline_tiles',baseline_path);module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);baseline=module.prepare
    rows=[]
    with tempfile.TemporaryDirectory() as temp:
        root=Path(temp);source=root/'synthetic.pdf';fixture(source,complexity=12000,pages=pages)
        for n in range(repeats):
            eager=root/f'eager-{n}';lazy=root/f'lazy-{n}';row={}
            def old():
                _,ms=timed(lambda:baseline(source,eager,pages));row.update(eager_ms=ms,eager_assets=sizes(eager))
            def new():
                _,ms=timed(lambda:prepare(source,lazy,pages,lazy=True));row.update(lazy_ms=ms,lazy_assets=sizes(lazy))
                path=lazy/'manifest.json';_,row['first_detail_ms']=timed(lambda:tile_path(source,path,pages,2,0,0));_,row['cached_detail_ms']=timed(lambda:tile_path(source,path,pages,2,0,0))
            for fn in ((old,new) if n%2==0 else (new,old)):fn()
            rows.append(row)
        return {'scope':'synthetic vector PDF, 12000 lines/page; process-local preprocessing and tile cache; OS cache uncontrolled; excludes upload, network and browser; lazy mode defers work, not total document render speed','pages':pages,'source_bytes':source.stat().st_size,'repeats':repeats,'baseline':'previous checkpoint eager' if baseline_path else 'optimized eager','median_ms':{k:round(statistics.median(r[k] for r in rows),2) for k in ['eager_ms','lazy_ms','first_detail_ms','cached_detail_ms']},'samples':rows}
if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('--pages',type=int,default=3);p.add_argument('--repeats',type=int,default=3);p.add_argument('--baseline-engine');p.add_argument('--output',default='benchmarks/quality.json');a=p.parse_args()
    if not 1<=a.pages<=20 or not 1<=a.repeats<=10:p.error('pages 1–20, repeats 1–10')
    data=run(a.pages,a.repeats,a.baseline_engine);Path(a.output).write_text(json.dumps(data,indent=2)+'\n');print(json.dumps(data,indent=2))
