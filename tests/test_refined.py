import io, tempfile, unittest
from pathlib import Path
from PIL import Image
from pypdf import PdfReader, PdfWriter
import pypdfium2 as pdfium
from reportlab.pdfgen import canvas
from engine.tiles import prepare, preview_path, tile_path, sha256
from engine.export import export_pdf
from review.app import create_app
from test_api import ACCOUNTS, HEAD, client, pdf
from fastapi.testclient import TestClient

class Refined(unittest.TestCase):
    def test_full_preview_and_high_zoom(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);source=root/'wide.pdf';c=canvas.Canvas(str(source),pagesize=(2800,900));c.setFillColorRGB(0,0,1);c.rect(2600,50,150,800,fill=1,stroke=0);c.save()
            out=root/'tiles';m=prepare(source,out,1,lazy=True)
            self.assertEqual([l['scale'] for l in m['pages'][0]['levels']], [.25,.5,1,2,4,8]);self.assertFalse((out/'1/5').exists())
            path=preview_path(source,out/'manifest.json',1)
            with Image.open(path) as im:
                self.assertEqual(im.width,320);self.assertLess(im.height,110);self.assertTrue(any(b>200 and r<50 for r,g,b in im.convert('RGB').getdata()))
            self.assertEqual(path,preview_path(source,out/'manifest.json',1));self.assertTrue(tile_path(source,out/'manifest.json',1,5,41,1).is_file())
            with self.assertRaises(KeyError):preview_path(source,out/'manifest.json',2)
            with self.assertRaises(KeyError):preview_path(source,out/'manifest.json',1,5000)
    def test_export_crop_rotation_alignment_unicode_and_original(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);base=root/'base.pdf';c=canvas.Canvas(str(base),pagesize=(600,400));c.drawString(100,100,'Vector original');c.save()
            for rotation in (0,90,180,270):
                src=root/f'{rotation}.pdf';dst=root/f'{rotation}-out.pdf';w=PdfWriter(clone_from=base);p=w.pages[0];p.cropbox.lower_left=(50,30);p.cropbox.upper_right=(550,380);p.rotate(rotation);w.write(src);digest=sha256(src)
                issue={'page':1,'id':'abcdef123456','status':'open','assignee':'architect','instruction':'Хаалга шилжүүлэх','shape':{'kind':'pin','points':[{'x':.3,'y':.65}]}}
                export_pdf(src,dst,[issue]);self.assertEqual(sha256(src),digest)
                r=PdfReader(dst);self.assertIn('Vector original',r.pages[0].extract_text());self.assertIn('Хаалга шилжүүлэх',r.pages[0]['/Annots'][-1].get_object()['/Contents']);self.assertEqual(r.pages[0].rotation,rotation)
                with pdfium.PdfDocument(dst) as doc:
                    p=doc[0];b=p.render(scale=1,draw_annots=False)
                    try:
                        im=b.to_pil().convert('RGB');x,y=round(im.width*.3),round(im.height*.65);red=[(px,py) for py in range(y-3,y+4) for px in range(x-3,x+4) if (lambda q:q[0]>150 and q[1]<90 and q[2]<90)(im.getpixel((px,py)))];self.assertGreater(len(red),10,f'rotation {rotation} {im.size} anchor {(x,y)}')
                    finally:b.close();p.close()
    def test_api_export_scope_and_revoked_session(self):
        with tempfile.TemporaryDirectory() as d:
            app=create_app(d,ACCOUNTS);ceo=client(app,'ceo');emp=client(app,'architect');other=client(app,'outsider');data=ceo.post('/api/upload?title=Plan&member=architect',content=pdf('Original')).json();rev=data['revision'];doc=data['document']
            issue=ceo.post(f'/api/documents/{doc}/issues',json={'revision':rev,'page':1,'assignee':'architect','instruction':'Move door','shape':{'kind':'arrow','points':[{'x':.3,'y':.4},{'x':.7,'y':.5}]}});self.assertEqual(issue.status_code,200)
            url=f'/api/revisions/{rev}/export';self.assertEqual(other.get(url).status_code,403);self.assertEqual(other.get(f'/api/revisions/{rev}/preview/1/320.png').status_code,403);self.assertEqual(emp.get(f'/api/revisions/{rev}/preview/1/320.png').status_code,200)
            result=emp.get(url);self.assertEqual(result.status_code,200,result.text[:200]);self.assertIn('Move door',PdfReader(io.BytesIO(result.content)).pages[0]['/Annots'][-1].get_object()['/Contents']);self.assertFalse(list(Path(d).glob('*.pdf')))
            token=emp.cookies['review_session'];self.assertNotEqual(token,ACCOUNTS['architect']['token']);emp.post('/api/logout');attacker=TestClient(app,headers=HEAD,cookies={'review_session':token});self.assertEqual(attacker.get('/api/me').status_code,401)
            legacy=TestClient(app,headers=HEAD,cookies={'review_session':ACCOUNTS['architect']['token']});self.assertEqual(legacy.get('/api/me').status_code,401)
