"""Generate deterministic, invented drawings with independently specified QA cases."""
import argparse
from io import BytesIO
from pathlib import Path

from pypdf import PdfReader, PdfWriter
from reportlab.pdfgen import canvas


def drawing(sheets, *, font='Helvetica'):
    buffer = BytesIO()
    pdf = canvas.Canvas(buffer, invariant=True)
    for lines, size, rotation, crop in sheets:
        pdf.setPageSize(size)
        pdf.setFont(font, 16)
        for index, line in enumerate(lines):
            pdf.drawString(70, size[1] - 75 - index * 32, line)
        pdf.showPage()
    pdf.save()
    writer = PdfWriter()
    for page, (_, _, rotation, crop) in zip(PdfReader(buffer).pages, sheets, strict=True):
        if crop:
            page.cropbox.lower_left, page.cropbox.upper_right = crop
        page.rotate(rotation)
        writer.add_page(page)
    result = BytesIO()
    writer.write(result)
    return result.getvalue()


def demo():
    return drawing([
        (['SHEET ID: A-101', 'TITLE: Ground floor', 'REVISION: A',
          'SEE SHEET: A-404', 'DIMENSION: -25 mm'], (600, 400), 0, None),
        (['SHEET ID: A-101', 'TITLE: Roof', 'REVISION: B'], (640, 460), 90,
         ((45, 30), (590, 435))),
        (['SHEET ID:', 'TITLE: Notes', 'REVISION: A'], (500, 350), 0, None),
        ([], (600, 400), 0, None),
    ])


def corrected():
    return drawing([
        (['SHEET ID: A-202', 'TITLE: Roof', 'REVISION: B'], (640, 460), 90,
         ((45, 30), (590, 435))),
        (['SHEET ID: A-101', 'TITLE: Ground floor', 'REVISION: B',
          'SEE SHEET: A-202', 'DIMENSION: 25 mm'], (600, 400), 0, None),
        (['SHEET ID: G-001', 'TITLE: Notes', 'REVISION: B'], (500, 350), 0, None),
    ])


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder', type=Path)
    args = parser.parse_args()
    args.folder.mkdir(parents=True, exist_ok=True)
    for name, content in [('demo-before.pdf', demo()), ('demo-after.pdf', corrected())]:
        with (args.folder / name).open('xb') as output:
            output.write(content)
