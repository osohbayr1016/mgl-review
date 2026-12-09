"""Compare in-process native work to isolated worker work; synthetic local only."""
import json, statistics, tempfile, time, sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from engine.benchmark import fixture
from engine.tiles import prepare, tile_path
from review.resources import Renderer


def timed(fn):
    t=time.perf_counter();fn();return (time.perf_counter()-t)*1000


def main():
    samples=[];worker=Renderer()
    with tempfile.TemporaryDirectory() as d:
        root=Path(d);src=root/'synthetic.pdf';fixture(src)
        for i in range(5):
            a=root/f'inprocess-{i}';b=root/f'isolated-{i}'
            direct=timed(lambda:prepare(src,a,3,lazy=True));isolated=timed(lambda:worker.run('prepare',src,b))
            t1=timed(lambda:tile_path(src,a/'manifest.json',1,3,0,0));t2=timed(lambda:worker.run('tile',src,b/'manifest.json',1,3,0,0))
            t3=timed(lambda:(b/'1/3/0_0.png').stat())
            samples.append(dict(direct_prepare_ms=direct,isolated_prepare_ms=isolated,direct_tile_ms=t1,isolated_tile_ms=t2,cached_stat_ms=t3))
    worker.close()
    output={'scope':'five local synthetic 3-page drawings, 12000 vector lines/page; native API vs reusable isolated worker wall clock; first sample includes child startup; cached stat only, not HTTP or browser; OS cache uncontrolled','samples':samples,'medians':{k:round(statistics.median(v[k] for v in samples),3) for k in samples[0]}}
    Path('benchmarks/isolation-p7.json').write_text(json.dumps(output,indent=2)+'\n');print(json.dumps(output['medians'],indent=2))

if __name__=='__main__':main()
