"""Synthetic drawing for the local PDFium and hosted PDF.js checks."""
from io import BytesIO
from pathlib import Path
import sys

from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas


def drawing():
    font = next((path for path in (Path('C:/Windows/Fonts/arial.ttf'),
                Path('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf')) if path.is_file()), None)
    if not font:
        raise FileNotFoundError('Cyrillic test font unavailable')
    pdfmetrics.registerFont(TTFont('PerformerTest', str(font)))
    out = BytesIO()
    page = canvas.Canvas(out, pagesize=(1000, 700))
    for name in ('Б.Өсөхбаяр', 'А.Үйлст', '', 'Н.Бат', 'Ц.Дөлгөөн'):
        page.setFont('PerformerTest', 10)
        for y in (20, 38, 56, 74):
            page.line(650, y, 980, y)
        for x in (650, 723, 785, 875, 980):
            page.line(x, 20, x, 74)
        page.drawString(788, 61, 'А.Үйлст')
        page.drawString(654, 25, 'Шалгасан')
        if name:
            page.drawString(788, 43, name)
        page.drawString(654, 61, 'Архитектор')
        page.drawString(654, 43, 'Гүйцэтгэсэн')
        page.drawString(788, 25, 'Б.Өсөхбаяр')
        page.drawString(878, 51, 'MEC-23/09')
        page.setFont('PerformerTest', 7)
        page.drawString(878, 39, 'ТГ шифр:')
        page.showPage()
    page.save()
    return out.getvalue()


if __name__ == '__main__':
    sys.stdout.buffer.write(drawing())
