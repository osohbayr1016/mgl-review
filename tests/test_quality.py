"""Regression coverage for lazy rendering, access checks and batched snapshots."""
import io, json, tempfile, unittest
from pathlib import Path
from unittest.mock import patch
from PIL import Image, ImageChops
import pypdfium2 as pdfium
from reportlab.pdfgen import canvas
from engine.tiles import prepare, tile_path, TILE
from review.service import ReviewService
from test_api import ACCOUNTS, client, pdf
from review.app import create_app

class Quality(unittest.TestCase):
    def test_lazy_tiles_fractional_pages_and_cache(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp); src=root/'input.pdf'; c=canvas.Canvas(str(src),pagesize=(801.25,630.75))
            for n in range(2):
                c.setStrokeColorRGB(.1,.3,.9); c.line(0,0,801,630);c.rect(100,200,600,300);c.drawString(500,510,'Fine line '+str(n));c.showPage()
            c.save(); out=root/'tiles'; m=prepare(src,out,2,lazy=True)
            self.assertTrue(m['lazy_tiles']);self.assertTrue((out/'1/0/0_0.png').is_file());self.assertFalse((out/'2').exists())
            level=m['pages'][1]['levels'][3];stitched=Image.new('RGB',(level['width'],level['height']))
            for y in range(level['rows']):
                for x in range(level['cols']):
                    path=tile_path(src,out/'manifest.json',2,3,x,y)
                    with Image.open(path) as image:stitched.paste(image,(x*TILE,y*TILE))
            with pdfium.PdfDocument(src) as doc:
                p=doc[1];b=p.render(scale=2,draw_annots=True)
                try:
                    expected=b.to_pil().convert('RGB').copy();d=ImageChops.difference(stitched,expected).convert('L')
                    self.assertLess(sum(d.histogram()[16:])/(stitched.width*stitched.height),.001)
                finally:b.close();p.close()
            with patch('engine.tiles.render_tile',side_effect=AssertionError('cached tile must not rerender')):
                self.assertTrue(tile_path(src,out/'manifest.json',2,3,0,0).is_file())
            for args in [(0,0,0,0),(2,99,0,0),(2,3,999,0),(2,3,-1,0)]:
                with self.assertRaises(KeyError):tile_path(src,out/'manifest.json',*args)
            self.assertFalse(list(out.rglob('*.tmp')))
    def test_lazy_authorization_and_snapshot_equivalence(self):
        with tempfile.TemporaryDirectory() as temp:
            app=create_app(temp,ACCOUNTS);ceo=client(app,'ceo');emp=client(app,'architect');other=client(app,'outsider')
            r=ceo.post('/api/upload?title=Quality&member=architect',content=pdf('Original'));self.assertEqual(r.status_code,200,r.text);doc,rev=r.json()['document'],r.json()['revision']
            tile=f'/api/revisions/{rev}/tiles/1/3/0_0.png';path=Path(temp)/'revisions'/rev/'tiles/1/3/0_0.png';self.assertFalse(path.exists())
            self.assertEqual(other.get(tile).status_code,403);self.assertFalse(path.exists());self.assertEqual(emp.get(tile).status_code,200);self.assertTrue(path.exists());self.assertEqual(emp.get(tile+'x').status_code,404)
            ids=[]
            for n in range(12):
                r=ceo.post(f'/api/documents/{doc}/issues',json={'revision':rev,'page':1,'assignee':'architect','instruction':f'Issue {n}','shape':{'kind':'pin','points':[{'x':.5,'y':.5}]}});self.assertEqual(r.status_code,200,r.text);ids.append(r.json()['id'])
            self.assertEqual(emp.post(f'/api/issues/{ids[0]}/comments',json={'text':'Check'}).status_code,200)
            with __import__('contextlib').closing(ReviewService(Path(temp)/'review.sqlite',initialize=False)) as s:
                trace=[];s.db.set_trace_callback(trace.append);actual=s.issues(doc,'ceo');queries=sum(q.lstrip().upper().startswith('SELECT') for q in trace);self.assertLessEqual(queries,6)
                expected={i:s.issue_view(i,'ceo') for i in ids};self.assertEqual({i['id']:i for i in actual},expected)
            self.assertEqual(other.get(f'/api/documents/{doc}/issues').status_code,403)

if __name__=='__main__':unittest.main()
