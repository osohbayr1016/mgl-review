import io
from pathlib import Path
import tempfile
import unittest

from reportlab.pdfgen import canvas
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
import pypdfium2 as pdfium

from engine.sheet_names import Cell, identify, sheet_name
from engine.tiles import prepare
from performer_pdf import drawing


def document(draw):
    output = io.BytesIO()
    c = canvas.Canvas(output, pagesize=(1000, 700))
    draw(c)
    c.save()
    return output.getvalue()


class SheetNames(unittest.TestCase):
    def test_local_performer_is_independent_of_drawing_number(self):
        with tempfile.TemporaryDirectory() as temp:
            source = Path(temp, 'stamp.pdf')
            try:
                source.write_bytes(drawing())
            except FileNotFoundError as exc:
                self.skipTest(str(exc))
            result = prepare(source, Path(temp, 'assets'), 5, lazy=True)
        self.assertEqual(result['performers'], {
            '1': 'Б.Өсөхбаяр', '2': 'А.Үйлст', '4': 'Н.Бат', '5': 'Ц.Дөлгөөн'})

    def test_local_manifest_keeps_original_ordinals_and_duplicate_codes(self):
        def draw(c):
            for code, title in [('A-101', 'First Floor Plan'), ('A-102', 'Roof Plan'), ('A-101', 'Details')]:
                c.drawString(430, 310, 'S-123')
                c.drawString(800, 100, 'Sheet Title')
                c.drawString(800, 78, title)
                c.drawString(800, 52, 'Sheet No.')
                c.setFont('Helvetica-Bold', 18)
                c.drawString(800, 22, code)
                c.showPage()
            c.drawString(410, 310, 'M-123')
            c.showPage()
            c.rect(800, 20, 180, 80)
            c.showPage()
        with tempfile.TemporaryDirectory() as temp:
            source = Path(temp, 'sample.pdf')
            source.write_bytes(document(draw))
            result = prepare(source, Path(temp, 'assets'), 5, lazy=True)
        self.assertEqual(result['sheet_names'], {
            '1': {'number':'A-101','title':'First Floor Plan'},
            '2': {'number':'A-102','title':'Roof Plan'},
            '3': {'number':'A-101','title':'Details'}})
        self.assertEqual([p['page'] for p in result['pages']], [1,2,3,4,5])

    def test_rotation_crop_and_split_text(self):
        for angle in (0, 90, 180, 270):
            def draw(c):
                c.translate(*{0:(40,30),90:(940,30),180:(940,630),270:(40,630)}[angle])
                c.rotate(angle)
                x = 440 if angle in (90,270) else 740
                c.drawString(x, 55, 'South Elevation')
                c.setFont('Helvetica', 16)
                c.drawString(x, 22, 'A-')
                c.drawString(x+17, 22, '102')
            with pdfium.PdfDocument(document(draw)) as pdf:
                page = pdf[0]
                page.set_cropbox(40,30,940,630)
                page.set_rotation(angle)
                self.assertEqual(sheet_name(page), {'number':'A-102','title':'South Elevation'}, angle)

    def test_mongolian(self):
        font = Path('C:/Windows/Fonts/arial.ttf')
        if not font.exists():
            font = Path('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf')
        if not font.exists():
            self.skipTest('Cyrillic test font unavailable')
        pdfmetrics.registerFont(TTFont('SheetTest', str(font)))
        def draw(c):
            c.setFont('SheetTest', 11)
            c.drawString(720, 104, 'Зургийн нэр: 1-р давхрын байгуулалт')
            c.drawString(730, 66, 'Зургийн дугаар')
            c.setFont('SheetTest', 17)
            c.drawString(730, 40, 'БА–103')
        with pdfium.PdfDocument(document(draw)) as pdf:
            self.assertEqual(sheet_name(pdf[0]), {'number':'БА-103','title':'1-р давхрын байгуулалт'})

    def test_uncertain_values(self):
        cells = [Cell('1:100',.82,.06,.02), Cell('2026-12-14',.78,.03,.01)]
        self.assertIsNone(identify(cells))
        cells.append(Cell('A-101',.88,.05,.02))
        self.assertEqual(identify(cells), {'number':'A-101','title':''})
        cells.append(Cell('A-102',.74,.05,.02))
        self.assertIsNone(identify(cells))

    def test_explicit_fields_beat_nearby_references(self):
        cells = [Cell('A-999',.91,.02,.035),
                 Cell('Зургийн дугаар: ББ-012',.72,.10,.015),
                 Cell('Зургийн нэр: Суурийн байгуулалт',.71,.16,.015),
                 Cell('Scale 1:100',.76,.13,.02)]
        self.assertEqual(identify(cells), {'number':'ББ-012','title':'Суурийн байгуулалт'})
        self.assertIsNone(identify([Cell('102',.84,.06,.01)]))
        self.assertEqual(identify([Cell('Sheet Number: 102',.84,.06,.01)]),
                         {'number':'102','title':''})
