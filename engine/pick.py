"""Local pilot only. Return a bounded object extent, never PDF content or paths."""
from itertools import islice
import json
from math import isfinite
from pathlib import Path

import pypdfium2.raw as raw

from engine.drawing_qa import open_pdf


def pick_bounds(source, manifest, number, x, y, tolerance):
    if not any(p['page'] == number for p in json.loads(Path(manifest).read_bytes())['pages']):
        raise KeyError('Page unavailable')
    labels = {raw.FPDF_PAGEOBJ_TEXT: 'PDF text', raw.FPDF_PAGEOBJ_IMAGE: 'PDF image',
              raw.FPDF_PAGEOBJ_PATH: 'PDF path', raw.FPDF_PAGEOBJ_FORM: 'PDF group'}
    with open_pdf(source) as doc:
        page = doc[number-1]
        try:
            left, bottom, right, top = page.get_bbox()
            rotation = page.get_rotation()
            width, height = page.get_size()
            px, py = x*width, y*height

            def display(u, v):
                if rotation == 90:
                    return v-bottom, u-left
                if rotation == 180:
                    return right-u, v-bottom
                if rotation == 270:
                    return top-v, right-u
                return u-left, top-v

            best, hit = float('inf'), None
            # A form has its own local coordinate system. Highlight the placed
            # group instead of using untransformed coordinates of nested objects.
            for obj in islice(page.get_objects(max_depth=1), 60000):
                if obj.type not in labels:
                    continue
                a, b, c, d = obj.get_bounds()
                if not all(map(isfinite, (a, b, c, d))):
                    continue
                x1, y1 = display(a, b)
                x2, y2 = display(c, d)
                x1, x2 = sorted((x1, x2))
                y1, y2 = sorted((y1, y2))
                if not (x1-tolerance <= px <= x2+tolerance and y1-tolerance <= py <= y2+tolerance):
                    continue
                w, h = max(.1, x2-x1), max(.1, y2-y1)
                if w*h <= best:
                    best = w*h
                    hit = dict(label=labels[obj.type]+' · bounds', d='M0 0H1V1H0Z',
                               transform=[w, 0, 0, h, x1, y1], fill=True)
            return hit
        finally:
            page.close()
