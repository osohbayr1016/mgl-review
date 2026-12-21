"""Read sheet identifiers from positioned PDF text. Never infer a sequence."""
from contextlib import closing
from dataclasses import dataclass
import re
import unicodedata

from pypdfium2 import raw


@dataclass(frozen=True)
class Cell:
    text: str
    x: float
    y: float
    size: float


NUMBER = re.compile(r'(?:sheet|drawing)\s*(?:no\.?|number|#|№)|(?:зургийн|хуудасны)\s*(?:дугаар|№|д/д)|лист\s*№?', re.I)
TITLE = re.compile(r'(?:(?:drawing|sheet)\s+(?:name|title)|(?:зургийн|хуудасны)\s+нэр(?:шил)?|наименование(?: чертежа)?|title)', re.I)
CODE = re.compile(r'([A-ZА-ЯЁӨҮ]{1,5})([-.]?)(\d{1,4}(?:[.-]\d{1,3})?[A-ZА-ЯЁӨҮ]?)')
OTHER = re.compile(r'(?:project|job|date|revision|rev\.?|scale|client|checked|drawn|approved|designed|'
                   r'огноо|масштаб|шалгасан|зурсан|гүйцэтгэсэн|баталсан|захиалагч|төслийн|'
                   r'өөрчлөлт|үе шат|гарын үсэг|sheet|drawing|хуудас|лист|стадия|марк|www\.)\b', re.I)
DRAWING = re.compile(r'plan|section|elevation|detail|layout|schedule|diagram|floor|roof|site|'
                     r'давхар|план|байгуулалт|огтлол|зүсэлт|фасад|хэсэглэл|зангилаа|'
                     r'бүдүүвч|схем|ерөнхий|харагдах|хучилт|суурь|дээвэр|байршил', re.I)


def _cells(text, box, rotation):
    """Group glyphs in visual order even when the PDF uses individual text runs."""
    left, bottom, right, top = box
    w, h = right-left, top-bottom
    width, height = (h, w) if rotation in (90, 270) else (w, h)
    glyphs = []
    for i in range(text.count_chars()):
        char = chr(raw.FPDFText_GetUnicode(text, i))
        if char.isspace() or unicodedata.category(char).startswith('C'):
            continue
        a, b, c, d = text.get_charbox(i)
        x, y = (a+c)/2-left, (b+d)/2-bottom
        if rotation == 90:
            x, y = y, w-x
        elif rotation == 180:
            x, y = w-x, h-y
        elif rotation == 270:
            x, y = h-y, x
        if not (0 <= x <= width and 0 <= y <= .33*height and abs(x/width-.5) >= .09):
            continue
        dx, dy = (d-b, c-a) if rotation in (90, 270) else (c-a, d-b)
        if dx > 0 and dy > 0:
            glyphs.append((x, y, dx, dy, char))
        if len(glyphs) > 5000:
            return []
    # Start with tall glyphs so punctuation and lowercase letters join their line.
    lines = []
    for glyph in sorted(glyphs, key=lambda g: -g[3]):
        _, y, _, size, _ = glyph
        line = min(lines, key=lambda row: abs(row[0][1]-y), default=None)
        if line and abs(line[0][1]-y) <= line[0][3]*.48:
            line.append(glyph)
        else:
            lines.append([glyph])
        if len(lines) > 400:
            return []
    cells = []
    for line in lines:
        _, y, _, size, _ = line[0]
        value, end, start = '', 0, 0
        for x, _, dx, _, char in sorted(line):
            gap = x-dx/2-end
            if value and gap > size*1.55:
                cells.append(Cell(value, start/width, y/height, size/height))
                value = ''
            if not value:
                start = x-dx/2
            elif gap > size*.32:
                value += ' '
            value += char
            end = x+dx/2
        cells.append(Cell(value, start/width, y/height, size/height))
    return cells


def _field(pattern, value):
    match = pattern.match(value)
    if match and (match.end() == len(value) or value[match.end()] in ' :.-'):
        return value[match.end():].lstrip(' :.-')
    return None


def _near(label, cell):
    dx, dy = cell.x-label.x, label.y-cell.y
    return (-.09 <= dx <= .12 and 0 < dy <= .065) or (0 < dx < .23 and abs(dy) <= .012)


def identify(cells):
    numbers, titles = [], []
    number_labels = [cell for cell in cells if _field(NUMBER, cell.text) == '']
    title_labels = [cell for cell in cells if _field(TITLE, cell.text) == '']
    if len(number_labels) > 20 or len(title_labels) > 20:
        return None
    for cell in cells:
        inline = _field(NUMBER, cell.text)
        value = unicodedata.normalize('NFKC', inline or cell.text)
        compact = re.sub(r'\s+', '', re.sub('[‐‑‒–—−]', '-', value)).upper()
        match = CODE.fullmatch(compact)
        labelled = bool(inline) or any(_near(other, cell) for other in number_labels)
        if not match and not (labelled and re.fullmatch(r'\d{1,4}', compact)):
            continue
        if not labelled and ((not match[2] and len(match[3]) < 3) or match[1] in {'REV','ISO','ГОСТ'}):
            continue
        if not labelled and (cell.y > .19 or .23 < cell.x < .69):
            continue
        score = 6*labelled + 2*(cell.x >= .69) + min(3, cell.size*100) - cell.y*9
        numbers.append((score, compact, cell))
    if not numbers:
        return None
    numbers.sort(key=lambda item: -item[0])
    if len(numbers) > 24:
        return None
    score, number, anchor = numbers[0]
    if any(score-other < .3 and code != number for other, code, _ in numbers[1:]):
        return None
    for cell in cells:
        dx, dy = abs(cell.x-anchor.x), cell.y-anchor.y
        if dx > .31 or not -.09 <= dy <= .24 or any(cell == n[2] for n in numbers):
            continue
        inline = _field(TITLE, cell.text)
        title = (inline if inline is not None else cell.text).strip()
        if len(title) > 180 or sum(c.isalpha() for c in title) < 3 or _field(NUMBER, title) is not None:
            continue
        labelled = bool(inline) or any(_near(other, cell) for other in title_labels)
        if not inline and (OTHER.match(title) or CODE.fullmatch(title.replace(' ', '').upper())):
            continue
        drawing = bool(DRAWING.search(title))
        if not (drawing or labelled or (cell.size >= anchor.size*.65 and dx < .12 and 0 < dy < .095)):
            continue
        rank = 7*labelled + 4*drawing + min(2, cell.size*100) - dx*3 - abs(dy)*5
        titles.append((rank, title))
    return {'number': number, 'title': max(titles)[1] if titles else ''}


def _performer(cells):
    names = set()
    labels = [c for c in cells if re.match(r'^гүйцэтгэсэн(?:[\s:.]|$)', c.text, re.I)]
    if len(labels) > 20:
        return None
    for label in labels:
        value = label.text[len('Гүйцэтгэсэн'):].lstrip(' :.')
        if not value:
            row = (c for c in cells if 0 < c.x-label.x <= .23 and
                   abs(c.y-label.y) <= label.size*.4 and .65 <= c.size/label.size <= 1.5)
            cell = min(row, key=lambda c: c.x, default=None)
            value = cell.text if cell else ''
        if 1 < len(value) <= 100 and all(c.isalpha() or c in " .'-" for c in value):
            # Small dots can be grouped with a nearby line of smaller type.
            names.add(re.sub(r"^([^\W\d_])(?:\s*\.\s*|\s+)", r"\1.", value))
    return next(iter(names)) if len(names) == 1 else None


def sheet_fields(page, text):
    """Optional metadata must never be required to open or prepare a sheet."""
    try:
        if 0 < text.count_chars() <= 100_000:
            cells = _cells(text, page.get_bbox(), page.get_rotation())
            return identify(cells), _performer(cells)
    except (ValueError, OverflowError, RuntimeError, ArithmeticError):
        pass
    return None, None


def sheet_name(page, text=None):
    if text is not None:
        return sheet_fields(page, text)[0]
    try:
        with closing(page.get_textpage()) as text:
            return sheet_fields(page, text)[0]
    except (ValueError, OverflowError, RuntimeError, ArithmeticError):
        return None
