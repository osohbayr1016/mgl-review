import math, tempfile, unittest
from pathlib import Path
from PIL import Image, ImageChops
import pypdfium2 as pdfium
from reportlab.pdfgen import canvas
from engine.tiles import prepare, render_tile, sha256, TILE

class Tiles(unittest.TestCase):
    def test_nonstandard_user_unit_keeps_tile_coordinates(self):
        from pypdf import PdfWriter
        from pypdf.generic import NameObject, NumberObject, RectangleObject
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / 'scaled.pdf'
            writer = PdfWriter()
            page = writer.add_blank_page(width=600, height=800)
            page.cropbox = RectangleObject([25, 100, 525, 700])
            page.rotate(90)
            page[NameObject('/UserUnit')] = NumberObject(3)
            writer.write(path)
            spec = prepare(path, Path(d) / 'assets', 1, lazy=True)['pages'][0]
            self.assertEqual((spec['width'], spec['height'], spec['user_unit']), (600, 500, 3))

    def test_stitch_and_source(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d); src=root/'test.pdf'; c=canvas.Canvas(str(src),pagesize=(800,630))
            c.setFillColorRGB(.1,.4,.7);c.rect(400,200,300,350,fill=1,stroke=0);c.line(50,50,790,610);c.drawString(490,300,'TEST 3000mm');c.save()
            digest=sha256(src); out=root/'assets'; m=prepare(src,out,1)
            self.assertEqual(digest,sha256(src));self.assertEqual(m['source_sha256'],digest)
            doc=pdfium.PdfDocument(src); page=doc[0]
            try:
                for level in m['pages'][0]['levels']:
                    s=level['scale']; full=page.render(scale=s,draw_annots=True); expected=full.to_pil().convert('RGB').copy();full.close()
                    stitched=Image.new('RGB',(level['width'],level['height']))
                    for y in range(level['rows']):
                        for x in range(level['cols']):
                            with Image.open(out/'1'/str(level['id'])/f'{x}_{y}.png') as tile: stitched.paste(tile,(x*TILE,y*TILE))
                    # Clipping can alter antialiasing by a pixel at tile boundaries.
                    diff=ImageChops.difference(expected,stitched).convert('L')
                    self.assertLess(sum(diff.histogram()[16:])/(stitched.width*stitched.height),0.001)
                with self.assertRaises(ValueError):render_tile(page,1,999,0)
                with self.assertRaises(FileExistsError):prepare(src,out)
            finally:page.close();doc.close()

if __name__=='__main__':unittest.main()
