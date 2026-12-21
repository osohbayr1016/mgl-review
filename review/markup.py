"""Canonical, bounded drawing geometry for assignments and versioned edits."""
import base64
import io
import re
from urllib.parse import urlsplit
from PIL import Image

SINGLE = {'pin', 'text', 'sticky', 'bookmark'}
PAIR = {'arrow', 'line', 'rect', 'ellipse', 'cloud', 'highlight', 'callout', 'image', 'triangle',
        'textbox', 'underline', 'strike', 'squiggly', 'centerline', 'dimension', 'leader',
        'section', 'stamp', 'hyperlink', 'region'}
PATH = {'pen', 'pencil', 'marker', 'brush', 'symbol', 'polyline', 'polygon', 'spline'}


def unit(n):
    return type(n) in (int, float) and 0 <= n <= 1


def geometry(value):
    if not isinstance(value, dict) or not isinstance(value.get('kind'), str):
        raise ValueError('Invalid markup type')
    if 'additional' in value:
        raise ValueError('Unexpected nested markups')
    kind, pts = value['kind'], value.get('points')
    if not isinstance(pts, list) or not 1 <= len(pts) <= 2048:
        raise ValueError('Invalid points')
    count = (1 if kind in SINGLE else 2 if kind in PAIR else
             3 if kind in {'arc', 'cloudCallout'} else 4 if kind == 'bezier' else None)
    if kind in PATH:
        if len(pts) < (3 if kind in {'polygon', 'spline'} else 2):
            raise ValueError('Too few points')
    elif len(pts) != count:
        raise ValueError('Invalid markup type or point count')
    if not all(isinstance(p, dict) and unit(p.get('x')) and unit(p.get('y')) for p in pts):
        raise ValueError('Invalid coordinates')
    shape = {'kind': kind, 'points': [{'x': p['x'], 'y': p['y']} for p in pts]}
    if kind == 'image' and any(pts[0][k] == pts[1][k] for k in ('x', 'y')):
        raise ValueError('Select an image area')
    if kind == 'brush':
        pressure = value.get('pressure')
        if not isinstance(pressure, list) or len(pressure) != len(pts) or not all(map(unit, pressure)):
            raise ValueError('Invalid pressure')
        shape['pressure'] = pressure
    if kind == 'polygon' and 'rings' in value:
        rings = value['rings']
        if (not isinstance(rings, list) or not rings or
                any(type(n) is not int or abs(n) < 3 for n in rings) or
                rings[0] < 0 or sum(map(abs, rings)) != len(pts)):
            raise ValueError('Invalid polygon rings')
        shape['rings'] = rings
    if kind == 'region':
        if type(value.get('sheet')) is not int or value['sheet'] < 1:
            raise ValueError('Invalid destination')
        shape['sheet'] = value['sheet']
    if kind == 'hyperlink':
        url = value.get('url')
        if (not isinstance(url, str) or len(url) > 2048 or not re.match(r'^https?://[^/\s]', url, re.I)
                or re.search(r'[\\\s\x00-\x1f]', url)):
            raise ValueError('Invalid URL')
        parsed = urlsplit(url)
        if not parsed.hostname or parsed.username is not None or parsed.port == 0:
            raise ValueError('Invalid URL')
        shape['url'] = url
    if kind == 'dimension' and any(key in value for key in ('scale', 'scaleY', 'unit', 'precision')):
        if type(value.get('scale')) not in (int, float) or not 0 < value['scale'] <= 1e12:
            raise ValueError('Invalid scale')
        shape['scale'] = value['scale']
        if 'scaleY' in value:
            if type(value['scaleY']) not in (int, float) or not 0 < value['scaleY'] <= 1e12:
                raise ValueError('Invalid vertical scale')
            shape['scaleY'] = value['scaleY']
        if 'unit' in value:
            if value['unit'] not in ('mm', 'cm', 'm', 'in', 'ft'):
                raise ValueError('Invalid length unit')
            shape['unit'] = value['unit']
        if 'precision' in value:
            if type(value['precision']) is not int or not 0 <= value['precision'] <= 6:
                raise ValueError('Invalid precision')
            shape['precision'] = value['precision']
    if 'angle' in value:
        if type(value['angle']) not in (int, float) or not -360 <= value['angle'] <= 360:
            raise ValueError('Invalid rotation')
        shape['angle'] = value['angle']
    for key in ('flip', 'locked'):
        if key in value:
            if type(value[key]) is not bool:
                raise ValueError('Invalid flag')
            shape[key] = value[key]
    if 'label' in value:
        if not isinstance(value['label'], str) or len(value['label']) > 256:
            raise ValueError('Invalid label')
        shape['label'] = value['label']
    return shape


def task_geometry(value):
    if not isinstance(value, dict) or 'additional' not in value:
        return geometry(value)
    first = value.copy()
    additional = first.pop('additional')
    if not isinstance(additional, list) or len(additional) >= 500:
        raise ValueError('A task can contain up to 500 markups')

    def member(item):
        clean = geometry(item)
        if 'note' in item:
            if not isinstance(item['note'], str) or len(item['note']) > 1000:
                raise ValueError('Invalid markup note')
            clean['note'] = item['note']
        if 'page' in item:
            if type(item['page']) is not int or item['page'] < 1:
                raise ValueError('Invalid markup page')
            clean['page'] = item['page']
        return clean

    shape = member(first)
    shape['additional'] = [member(item) for item in additional]
    if any(item['kind'] == 'image' for item in shape['additional']):
        raise ValueError('Only the first task markup can be an image')
    return shape


def check_destination(shape, manifest):
    pages = {p['page'] for p in manifest['pages']}
    if any(('page' in item and item['page'] not in pages) or
           (item['kind'] == 'region' and item['sheet'] not in pages)
           for item in (shape, *shape.get('additional', []))):
        raise ValueError('Choose an existing sheet')


def image_bytes(encoded, *, max_bytes=65536, max_edge=768):
    if not isinstance(encoded, str) or len(encoded) > ((max_bytes+2)//3)*4:
        raise ValueError('Choose a JPEG image')
    data = base64.b64decode(encoded, validate=True)
    if not data.endswith(b'\xff\xd9') or len(data) > max_bytes:
        raise ValueError('Invalid JPEG')
    try:
        with Image.open(io.BytesIO(data), formats=['JPEG']) as img:
            if max(img.size) > max_edge:
                raise ValueError('Image exceeds size limit')
            img.load()
    except (OSError, Image.DecompressionBombError, SyntaxError) as exc:
        raise ValueError('Invalid JPEG') from exc
    return data
