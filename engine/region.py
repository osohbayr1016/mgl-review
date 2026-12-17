"""Lossless viewport regions in the browser viewer's canonical page geometry."""
from io import BytesIO
import math

import pypdfium2 as pdfium
import pypdfium2.raw as raw


def render_region(page, geometry, scale, region):
    width, height = region['width'], region['height']
    if not all(type(n) is int and 1 <= n <= 2048 for n in (width, height)):
        raise ValueError('Invalid output size')
    if (page.get_rotation() != geometry['rotation'] or
            any(abs(a - b) >= 0.02 for a, b in zip(page.get_bbox(), geometry['view'], strict=True))):
        raise ValueError('Sheet crop or rotation differs')
    x_scale = geometry['width'] * scale / page.get_width()
    y_scale = geometry['height'] * scale / page.get_height()
    if (not all(math.isfinite(n) and n > 0 for n in (x_scale, y_scale)) or
            abs(x_scale - y_scale) > 0.001 * max(x_scale, y_scale)):
        raise ValueError('Sheet dimensions differ')
    left, top = region['offset']
    matrix = raw.FS_MATRIX(x_scale, 0, 0, y_scale, -left, -top)
    clip = raw.FS_RECTF(0, 0, width, height)
    flags = raw.FPDF_ANNOT | raw.FPDF_REVERSE_BYTE_ORDER | raw.FPDF_RENDER_LIMITEDIMAGECACHE
    bitmap = pdfium.PdfBitmap.new_native(width, height, raw.FPDFBitmap_BGRx, rev_byteorder=True)
    try:
        bitmap.fill_rect((255, 255, 255, 255), 0, 0, width, height)
        raw.FPDF_RenderPageBitmapWithMatrix(bitmap, page, matrix, clip, flags)
        with BytesIO() as png, bitmap.to_pil() as image, image.convert('RGB') as rgb:
            rgb.save(png, format='PNG', compress_level=2)
            return png.getvalue()
    finally:
        bitmap.close()
