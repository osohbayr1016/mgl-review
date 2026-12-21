"""Native PDFium proof of concept: immutable source, bounded tile rendering."""
import argparse, hashlib, json, math, os, tempfile
from collections import OrderedDict
from pathlib import Path
import pypdfium2 as pdfium
from pypdf import PdfReader
from engine.sheet_names import sheet_fields

TILE = 512
SCALES = (.25, .5, 1, 2)
DETAIL_SCALES = (4, 8)
MAX_TILES = 20000
MAX_FULL_PIXELS = 8_000_000
MAX_PAGE_COUNT = 2000
MAX_INITIAL_TILES = 256
MAX_TEXT_CHARS = 2_000_000
# All callers share the PDFium lock in the API; bounded decoded page reuse.
RASTER_CACHE_BYTES = 24 * 1024**2
RASTER_CACHE_PAGE_PIXELS = 2_500_000
_raster_cache = OrderedDict()
_raster_seen = OrderedDict()
_raster_bytes = 0

def sha256(path):
    with open(path, 'rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()

def render_tile(page, scale, x, y, tile=TILE):
    w,h=page.get_size(); W,H=math.ceil(w*scale), math.ceil(h*scale)
    left, top=x*tile,y*tile
    right,bottom=min(left+tile,W),min(top+tile,H)
    if min(x,y)<0 or left>=W or top>=H: raise ValueError('Tile outside page')
    # Native crop values are in page units; use integer pixel boundaries.
    crop=(left/scale, (H-bottom)/scale, (W-right)/scale, top/scale)
    bitmap=page.render(scale=scale,crop=crop,draw_annots=True,limit_image_cache=True)
    try:
        im=bitmap.to_pil().convert('RGB').copy()
        if im.size != (right-left,bottom-top): raise RuntimeError(f'Tile size mismatch: {im.size}')
        return im
    finally: bitmap.close()

def write_level(page, level, folder):
    """Render once when bounded, avoiding repeated vector traversal per tile."""
    folder.mkdir(parents=True, exist_ok=True)
    full = None
    if level['width'] * level['height'] <= MAX_FULL_PIXELS:
        bitmap = page.render(scale=level['scale'], draw_annots=True, limit_image_cache=True)
        try: full = bitmap.to_pil().convert('RGB').copy()
        finally: bitmap.close()
    try:
        for y in range(level['rows']):
            for x in range(level['cols']):
                left,top=x*TILE,y*TILE
                im = full.crop((left,top,min(left+TILE,level['width']),min(top+TILE,level['height']))) if full else render_tile(page,level['scale'],x,y)
                try: im.save(folder/f'{x}_{y}.png', compress_level=3)
                finally: im.close()
    finally:
        if full: full.close()

def render_lazy_tile(source, manifest, page_no, level, x, y):
    global _raster_bytes
    W,H=level['width'],level['height']; left,top=x*TILE,y*TILE
    box=(left,top,min(left+TILE,W),min(top+TILE,H))
    if W*H<=RASTER_CACHE_PAGE_PIXELS and level['cols']*level['rows']>1:
        key=(str(Path(source).resolve()),manifest['source_sha256'],page_no,level['scale'])
        full=_raster_cache.get(key)
        # First tile stays fast. Promote only on a second distinct cache miss,
        # and only if enough tiles remain to amortize the full-page render.
        if full is None and level['cols']*level['rows']>=8 and key not in _raster_seen:
            _raster_seen[key]=None
            if len(_raster_seen)>128:_raster_seen.popitem(last=False)
            with pdfium.PdfDocument(source) as doc:
                page=doc[page_no-1]
                try:return render_tile(page,level['scale'],x,y)
                finally:page.close()
        if full is None and level['cols']*level['rows']<8:
            with pdfium.PdfDocument(source) as doc:
                page=doc[page_no-1]
                try:return render_tile(page,level['scale'],x,y)
                finally:page.close()
        if full is None:
            _raster_seen.pop(key,None)
            with pdfium.PdfDocument(source) as doc:
                page=doc[page_no-1]
                try:
                    bitmap=page.render(scale=level['scale'],draw_annots=True,limit_image_cache=True)
                    try:full=bitmap.to_pil().convert('RGB').copy()
                    finally:bitmap.close()
                finally:page.close()
            needed=full.width*full.height*3
            while _raster_cache and _raster_bytes+needed>RASTER_CACHE_BYTES:
                _,old=_raster_cache.popitem(last=False);_raster_bytes-=old.width*old.height*3;old.close()
            _raster_cache[key]=full;_raster_bytes+=needed
        else:_raster_cache.move_to_end(key)
        return full.crop(box)
    with pdfium.PdfDocument(source) as doc:
        page=doc[page_no-1]
        try:return render_tile(page,level['scale'],x,y)
        finally:page.close()

def tile_path(source, manifest_path, page_no, level_no, x, y):
    """Caller serializes PDFium access. Materialize only a validated tile, atomically."""
    manifest_path = Path(manifest_path)
    m = json.loads(manifest_path.read_text())
    spec = next((p for p in m['pages'] if p['page'] == page_no), None)
    level = next((l for l in spec['levels'] if l['id'] == level_no), None) if spec else None
    if not level or not (0 <= x < level['cols'] and 0 <= y < level['rows']): raise KeyError('Tile outside manifest')
    path = manifest_path.parent/str(page_no)/str(level_no)/f'{x}_{y}.png'
    if path.is_file(): return path
    if not m.get('lazy_tiles'): raise KeyError('Tile unavailable')
    path.parent.mkdir(parents=True, exist_ok=True)
    im=render_lazy_tile(source,m,page_no,level,x,y)
    tmp = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, suffix='.tmp', delete=False) as f:
            tmp = Path(f.name); im.save(f, format='PNG', compress_level=3)
        os.replace(tmp,path)
    finally:
        im.close()
        if tmp: tmp.unlink(missing_ok=True)
    return path

def preview_path(source, manifest_path, page_no, size=320):
    manifest_path=Path(manifest_path)
    if size not in (320, 1200):raise KeyError('Invalid preview size')
    m=json.loads(manifest_path.read_text())
    spec=next((p for p in m['pages'] if p['page']==page_no),None)
    if spec is None:raise KeyError('Page unavailable')
    target=manifest_path.parent/'previews'/f'{page_no}-{size}.png'
    if target.is_file():return target
    target.parent.mkdir(parents=True,exist_ok=True)
    with pdfium.PdfDocument(source) as doc:
        page=doc[page_no-1]
        try:
            b=page.render(scale=size/max(spec['width'],spec['height']),draw_annots=True,limit_image_cache=True)
            try: im=b.to_pil().convert('RGB').copy()
            finally:b.close()
        finally:page.close()
    tmp=None
    try:
        with tempfile.NamedTemporaryFile(dir=target.parent,delete=False) as f:
            tmp=Path(f.name);im.save(f,format='PNG',compress_level=3)
        os.replace(tmp,target)
    finally:
        im.close()
        if tmp:tmp.unlink(missing_ok=True)
    return target

def prepare(source, output, pages=3, *, lazy=False):
    source=Path(source); output=Path(output)
    if output.exists(): raise FileExistsError('Use a new output directory; immutable assets')
    if not 1 <= pages <= MAX_PAGE_COUNT: raise ValueError('Page count outside processing budget')
    digest=sha256(source); doc=pdfium.PdfDocument(source)
    output.parent.mkdir(parents=True,exist_ok=True)
    try:
        specs=[]; total=0
        for n in range(min(pages,len(doc))):
            page=doc[n]
            try:
                w,h=page.get_size()
                if not all(math.isfinite(v) and 0 < v <= 100000 for v in (w,h)):raise ValueError("Page dimensions outside processing budget")
                levels=[]
                for i,s in enumerate(SCALES + DETAIL_SCALES if lazy else SCALES):
                    W,H=math.ceil(w*s),math.ceil(h*s)
                    cols,rows=math.ceil(W/TILE),math.ceil(H/TILE)
                    if not lazy: total+=cols*rows
                    levels.append(dict(id=i,scale=s,width=W,height=H,cols=cols,rows=rows))
                specs.append(dict(page=n+1,width=w,height=h,levels=levels))
            finally: page.close()
        # PDFium returns raw page coordinates. Keep the tile grid intact and
        # give measurement tools the physical size of a single coordinate.
        with source.open('rb') as stream:
            reader=PdfReader(stream)
            for spec in specs:
                unit=float(reader.pages[spec['page']-1].user_unit)
                if not math.isfinite(unit) or not 0 < unit <= 75000:
                    raise ValueError('Invalid PDF user unit')
                if unit != 1:
                    spec['user_unit']=unit
        if lazy and specs[0]['levels'][0]['cols'] * specs[0]['levels'][0]['rows'] > MAX_INITIAL_TILES: raise ValueError('Initial preview exceeds tile budget')
        if not lazy and total>MAX_TILES: raise ValueError(f'Tile budget exceeded: {total}')
        with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
            stage=Path(tmp)/'assets'; stage.mkdir()
            for spec in specs:
                page=doc[spec['page']-1]
                try:
                    for level in spec['levels']:
                        if lazy and (spec['page'] != 1 or level['id'] != 0): continue
                        write_level(page,level,stage/str(spec['page'])/str(level['id']))
                finally: page.close()
            text_index=[]; remaining=MAX_TEXT_CHARS
            sheet_names={}; performers={}
            for spec in specs:
                page=doc[spec['page']-1]
                try:
                    tp=page.get_textpage()
                    try:
                        count=tp.count_chars()
                        take=min(count,100000,remaining)
                        if take == count:
                            name, performer = sheet_fields(page, tp)
                            if name:
                                sheet_names[str(spec['page'])]=name
                            if performer:
                                performers[str(spec['page'])]=performer
                        text_index.append(dict(page=spec['page'],text=tp.get_text_range(0,take) if take else '',truncated=count>take))
                        remaining-=take
                    finally:tp.close()
                finally:page.close()
            (stage/'text.json').write_text(json.dumps(text_index,ensure_ascii=True))
            manifest=dict(version=1,lazy_tiles=lazy,source_sha256=digest,tile_size=TILE,total_pages=len(doc),pages=specs)
            if sheet_names:
                manifest['sheet_names']=sheet_names
            if performers:
                manifest['performers']=performers
            (stage/'manifest.json').write_text(json.dumps(manifest,indent=2))
            if sha256(source)!=digest: raise RuntimeError('Source changed during processing')
            os.rename(stage,output)
        return manifest
    finally: doc.close()

if __name__=='__main__':
    p=argparse.ArgumentParser(); p.add_argument('source');p.add_argument('output');p.add_argument('--pages',type=int,default=3);p.add_argument('--lazy',action='store_true')
    a=p.parse_args();print(json.dumps(prepare(a.source,a.output,a.pages,lazy=a.lazy),indent=2))
