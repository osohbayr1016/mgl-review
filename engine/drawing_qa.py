"""Deterministic checks on explicit drawing labels and visible native PDF text."""
from collections import defaultdict
from contextlib import closing
from dataclasses import dataclass
from hashlib import file_digest, sha256
import json
from pathlib import Path
import re
import unicodedata

import pypdfium2 as pdfium
from pypdfium2 import raw


VERSION = 1
MAX_PAGES = 200
MAX_PAGE_CHARS = 30_000
MAX_DOCUMENT_CHARS = 300_000
MAX_FINDINGS = 400
PAGE_REGION = [0, 0, 1, 1]
SHEET_ID = re.compile(r'[\w]+(?:[-./][\w]+)*\Z')
LABEL = re.compile(
    r'^\s*(SHEET (?:ID|NO\.?|NUMBER)|ХУУДАСНЫ ДУГААР|TITLE|ЗУРГИЙН НЭР|'
    r'REVISION|ХУВИЛБАР|SEE SHEET|ЛАВЛАХ ХУУДАС|DIMENSION|ХЭМЖЭЭС)'
    r'\s*[:：]\s*(.*?)\s*$', re.IGNORECASE)
FIELDS = {
    'sheet id': 'sheet', 'sheet no': 'sheet', 'sheet no.': 'sheet',
    'sheet number': 'sheet', 'хуудасны дугаар': 'sheet',
    'title': 'title', 'зургийн нэр': 'title',
    'revision': 'revision', 'хувилбар': 'revision',
    'see sheet': 'reference', 'лавлах хуудас': 'reference',
    'dimension': 'dimension', 'хэмжээс': 'dimension',
}
NONPOSITIVE = re.compile(r'([+\-−]?[0-9]{1,12}(?:[.,][0-9]{1,8})?)\s*(mm|cm|m|мм|см|м)\Z', re.I)


class InvalidPDF(ValueError):
    pass


class EncryptedPDF(ValueError):
    pass


def open_pdf(source):
    try:
        document = pdfium.PdfDocument(source)
    except pdfium.PdfiumError as error:
        if error.err_code in (raw.FPDF_ERR_PASSWORD, raw.FPDF_ERR_SECURITY):
            raise EncryptedPDF from error
        raise InvalidPDF from error
    if raw.FPDF_GetSecurityHandlerRevision(document) != -1:
        document.close()
        raise EncryptedPDF
    return document


def normalized(text):
    return ' '.join(unicodedata.normalize('NFC', text).casefold().split())


def fingerprint(value):
    return sha256(json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode()).hexdigest()


@dataclass(frozen=True)
class Label:
    value: str
    evidence: str
    region: list[float]


def display_region(box, crop, rotation):
    """PDF user points to the viewer's rotated, top-left, normalized coordinates."""
    l, b, r, t = crop
    x0, y0, x1, y1 = box
    x0, y0, x1, y1 = max(l, x0), max(b, y0), min(r, x1), min(t, y1)
    if x0 >= x1 or y0 >= y1:
        return None
    left, bottom, right, top = (x0-l)/(r-l), (y0-b)/(t-b), (x1-l)/(r-l), (y1-b)/(t-b)
    return {
        0: [left, 1-top, right, 1-bottom],
        90: [bottom, left, top, right],
        180: [1-right, bottom, 1-left, top],
        270: [1-top, 1-right, 1-bottom, 1-left],
    }[rotation]


def native_lines(textpage, count):
    """Keep PDFium character indices even when Python string offsets differ."""
    chars, indices = [], []
    for index in range(count):
        code = raw.FPDFText_GetUnicode(textpage, index)
        if code in (10, 13):
            if chars:
                yield ''.join(chars), indices
                chars, indices = [], []
        elif 0 < code <= 0x10ffff and not 0xd800 <= code <= 0xdfff:
            chars.append(chr(code))
            indices.append(index)
    if chars:
        yield ''.join(chars), indices


def extract(page, count, textpage):
    crop, rotation = page.get_bbox(), page.get_rotation()
    fields = defaultdict(list)
    for line, indices in native_lines(textpage, count):
        if len(line) > 240 or not (match := LABEL.fullmatch(line)):
            continue
        boxes = [textpage.get_charbox(indices[i]) for i in range(*match.span()) if not line[i].isspace()]
        if not boxes or any(display_region(box, crop, rotation) is None for box in boxes):
            continue
        box = [min(x[0] for x in boxes), min(x[1] for x in boxes),
               max(x[2] for x in boxes), max(x[3] for x in boxes)]
        key = FIELDS[match[1].casefold()]
        fields[key].append(Label(match[2], line.strip(), display_region(box, crop, rotation)))
    return fields


def inspect_page(page, remaining):
    with closing(page.get_textpage()) as text:
        count = text.count_chars()
        if count < 0 or count > min(remaining, MAX_PAGE_CHARS):
            return 'text_limit', {}, None, 0
        if count:
            visible = normalized(text.get_text_bounded(*page.get_bbox()))
            if visible and '\ufffd' not in visible:
                fields = extract(page, count, text)
                return 'vector' if fields else 'unrecognized_labels', fields, fingerprint(visible), count
    objects = raw.FPDFPage_CountObjects(page)
    annotations = raw.FPDFPage_GetAnnotCount(page)
    status = 'empty' if objects == 0 and annotations == 0 else 'text_unavailable'
    return status, {}, None, count


def analyze(source, manifest, target, cancel):
    source, cancel = Path(source), Path(cancel)
    source_hash = json.loads(Path(manifest).read_text(encoding='utf-8'))['source_sha256']
    original_stat = source.stat()
    with source.open('rb') as stream:
        if file_digest(stream, 'sha256').hexdigest() != source_hash:
            raise InvalidPDF('Original PDF differs from the ingested revision')
    findings, pages = [], []
    remaining, limited = MAX_DOCUMENT_CHARS, False
    seen = set()

    def add(rule, number, label, severity='warning'):
        nonlocal limited
        evidence = normalized(label.evidence)
        key = fingerprint([rule, VERSION, number, evidence, label.region])[:32]
        if key in seen:
            return
        if len(findings) >= MAX_FINDINGS:
            limited = True
            return
        seen.add(key)
        findings.append({'id': fingerprint([source_hash, key])[:32], 'rule': rule,
                         'version': VERSION, 'page': number, 'severity': severity,
                         'evidence': label.evidence, 'region': label.region, 'confidence': 1.0})

    with open_pdf(source) as document:
        total = len(document)
        if not 1 <= total <= MAX_PAGES:
            return 'page_limit'
        extracted, sheet_ids = [], defaultdict(list)
        for number in range(1, total+1):
            if cancel.exists():
                return 'canceled'
            with closing(document[number-1]) as page:
                status, labels, digest, used = inspect_page(page, remaining)
                remaining -= used
            identity = None
            if status == 'empty':
                add('empty_page', number, Label('', 'No page objects or annotations', PAGE_REGION))
            if 'sheet' in labels:
                candidates = {normalized(label.value) for label in labels['sheet']
                              if SHEET_ID.fullmatch(label.value)}
                if len(candidates) == 1 and all(SHEET_ID.fullmatch(label.value) for label in labels['sheet']):
                    identity = candidates.pop()
                    sheet_ids[identity].append((number, labels))
                elif not any(label.value for label in labels['sheet']):
                    add('missing_sheet_id', number, labels['sheet'][0], 'error')
                else:
                    for label in labels['sheet']:
                        add('ambiguous_sheet_id', number, label)
            for field in ('title', 'revision'):
                if len({normalized(label.value) for label in labels.get(field, []) if label.value}) > 1:
                    for label in labels[field]:
                        add(f'conflicting_{field}', number, label)
            for label in labels.get('dimension', []):
                if (match := NONPOSITIVE.fullmatch(label.value)) and float(match[1].replace('−', '-').replace(',', '.')) <= 0:
                    add('nonpositive_dimension', number, label)
            extracted.append(labels)
            pages.append({'page': number, 'status': status, 'sheet_id': identity, 'text_sha256': digest})

        complete_inventory = all(page['sheet_id'] or page['status'] == 'empty' for page in pages)
        for duplicates in sheet_ids.values():
            if len(duplicates) < 2:
                continue
            for number, labels in duplicates:
                add('duplicate_sheet_id', number, labels['sheet'][0], 'error')
            for field in ('title', 'revision'):
                values = {normalized(label.value) for _, labels in duplicates
                          for label in labels.get(field, []) if label.value}
                if len(values) > 1:
                    for number, labels in duplicates:
                        for label in labels.get(field, []):
                            add(f'inconsistent_sheet_{field}', number, label)
        if complete_inventory:
            for number, labels in enumerate(extracted, 1):
                for label in labels.get('reference', []):
                    if SHEET_ID.fullmatch(label.value) and normalized(label.value) not in sheet_ids:
                        add('unresolved_sheet_reference', number, label)

    if cancel.exists():
        return 'canceled'
    final_stat = source.stat()
    if (original_stat.st_size, original_stat.st_mtime_ns, original_stat.st_ino) != (
            final_stat.st_size, final_stat.st_mtime_ns, final_stat.st_ino):
        raise InvalidPDF('Original PDF changed during QA')
    result = {'version': VERSION, 'source_sha256': source_hash, 'pages': pages,
              'findings': findings, 'inventory_complete': complete_inventory,
              'findings_truncated': limited, 'coverage': 'complete' if complete_inventory and not limited else 'partial'}
    Path(target).write_text(json.dumps(result, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
    return 'ready'
