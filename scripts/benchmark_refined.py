"""Measure adjacent tile group cold generation, including PNG encode and disk I/O."""
import argparse, importlib.util, json, shutil, statistics, tempfile, time, sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from engine.benchmark import fixture
from engine import tiles
from PIL import Image,ImageChops

def run(baseline_path,repeats):
    spec=importlib.util.spec_from_file_location('old_tiles',baseline_path);old=importlib.util.module_from_spec(spec);spec.loader.exec_module(old)
    samples=[]
    with tempfile.TemporaryDirectory() as d:
        root=Path(d);src=root/'source.pdf';fixture(src,complexity=12000,pages=1)
        for n in range(repeats):
            source=root/f'source-{n}.pdf';shutil.copyfile(src,source);a=root/f'old-{n}';b=root/f'new-{n}'
            old.prepare(source,a,1,lazy=True);m=tiles.prepare(source,b,1,lazy=True);level=m['pages'][0]['levels'][2];coords=[(x,y) for y in range(level['rows']) for x in range(level['cols'])];row={}
            def group(engine,folder,label):
                start=time.perf_counter()
                for i,(x,y) in enumerate(coords):
                    engine.tile_path(source,folder/'manifest.json',1,2,x,y)
                    if i==0:row[label+'_first_ms']=(time.perf_counter()-start)*1000
                row[label+'_group_ms']=(time.perf_counter()-start)*1000
            for engine,folder,label in ([(old,a,'old'),(tiles,b,'new')] if n%2==0 else [(tiles,b,'new'),(old,a,'old')]):group(engine,folder,label)
            # Both renderers should yield the same pixels except tiny anti-aliasing at tile borders.
            pixels=changed=0
            for x,y in coords:
                with Image.open(a/f'1/2/{x}_{y}.png') as x1,Image.open(b/f'1/2/{x}_{y}.png') as x2:
                    hist=ImageChops.difference(x1,x2).convert('L').histogram();changed+=sum(hist[16:]);pixels+=x1.width*x1.height
            row['pixel_fraction_delta_gt15']=changed/pixels;samples.append(row)
    return {'scope':'synthetic 12,000-vector-line page; all adjacent scale-1 tiles, process-local native render+PNG encode+disk, no upload/network/browser. Cold decoded cache for each group; OS cache uncontrolled.', 'repeats':repeats,'tiles_per_group':len(coords),'median':{k:round(statistics.median(r[k] for r in samples),6) for k in samples[0]},'samples':samples}
if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('--baseline-engine',required=True);p.add_argument('--repeats',type=int,default=5);p.add_argument('--output',default='benchmarks/refined.json');a=p.parse_args();r=run(a.baseline_engine,a.repeats);Path(a.output).write_text(json.dumps(r,indent=2)+'\n');print(json.dumps(r['median'],indent=2))
