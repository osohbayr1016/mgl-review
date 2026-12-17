import base64
import io
import tempfile
import unittest

from PIL import Image
from pypdf import PdfReader
from review.app import create_app
from review.markup import geometry, PAIR, PATH, SINGLE
from test_api import ACCOUNTS, client, pdf


class MarkupTests(unittest.TestCase):
    def test_dimension_scale_roundtrip_and_export(self):
        points = [dict(x=.25, y=.5), dict(x=.75, y=.5)]
        shape = dict(kind='dimension', points=points, scale=10, scaleY=20, unit='m', precision=3, angle=90)
        for bad in [dict(unit='px'), dict(precision=True), dict(precision=7), dict(scaleY=0), dict(scale=None)]:
            with self.assertRaises(ValueError):
                geometry({**shape, **bad})
        with tempfile.TemporaryDirectory() as folder:
            app = create_app(folder, ACCOUNTS)
            owner, member = client(app, 'ceo'), client(app, 'architect')
            source = pdf('Plan')
            data = owner.post('/api/upload?title=Plan&member=architect', content=source).json()
            route = '/api/documents/'+data['document']+'/markups'
            body = dict(revision=data['revision'], page=1, shape=shape, instruction='Verify length')
            response = member.post(route, json=body)
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(owner.get(route).json()[0]['shape'], shape)
            revision = '/api/revisions/'+data['revision']
            exported = owner.get(revision+'/export')
            self.assertEqual(exported.status_code, 200)
            self.assertIn('6.000 m', PdfReader(io.BytesIO(exported.content)).pages[0].extract_text())
            self.assertEqual(owner.get(revision+'/original').content, source)

    def test_emoji_pin_preserves_point_message_and_original(self):
        with tempfile.TemporaryDirectory() as folder:
            app=create_app(folder,ACCOUNTS)
            owner,member=client(app,'ceo'),client(app,'architect')
            source=pdf('Sheet for emoji')
            data=owner.post('/api/upload?title=Plan&member=architect',content=source).json()
            route='/api/documents/'+data['document']+'/markups'
            shape=dict(kind='pin',points=[dict(x=.4,y=.55)],label='😠')
            body=dict(revision=data['revision'],page=1,instruction='Хэмжээг шалгаарай',shape=shape)
            saved=member.post(route,json=body)
            self.assertEqual(saved.status_code,200,saved.text)
            self.assertEqual(owner.get(route).json()[0]['shape'],shape)
            revision='/api/revisions/'+data['revision']
            result=owner.get(revision+'/export')
            self.assertEqual(result.status_code,200,result.text if not result.is_success else '')
            page=PdfReader(io.BytesIO(result.content)).pages[0]
            self.assertGreater(len(page.images),0)
            note=page['/Annots'][0].get_object()['/Contents']
            self.assertIn(body['instruction'],note)
            self.assertIn('😠',note)
            self.assertEqual(owner.get(revision+'/original').content,source)

    def test_invalid_shapes(self):
        points = [{'x': .25, 'y': .15}, {'x': .75, 'y': .85}]
        for bad in [{'kind': 'unknown'}, {'kind': 'polygon'}, {'kind': 'line', 'angle': 900},
                    {'kind': 'region', 'sheet': True}, {'kind': 'hyperlink', 'url': 'javascript:x'},
                    {'kind': 'brush', 'pressure': [1, -1]}, {'kind': 'brush', 'pressure': [.9]},
                    {'kind': 'dimension', 'scale': -1}, {'kind': 'arc'}, {'kind': 'bezier'},
                    {'kind': 'line', 'points': [points[0], {'x': True, 'y': 1}]}]:
            with self.subTest(shape=bad), self.assertRaises(ValueError):
                geometry({'points': points, **bad})

    def test_member_shared_markup_without_assignment(self):
        with tempfile.TemporaryDirectory() as folder:
            app = create_app(folder, ACCOUNTS)
            owner, member, outside = (client(app, name) for name in ('ceo', 'architect', 'outsider'))
            original = pdf('Shared plan')
            data = owner.post('/api/upload?title=Plan&member=architect', content=original).json()
            base = '/api/documents/' + data['document']
            route = base + '/markups'
            points = [{'x': .25, 'y': .25}, {'x': .75, 'y': .75}]
            body = dict(revision=data['revision'], page=1, shape=dict(kind='arrow', points=points))
            self.assertEqual(outside.post(route, json=body).status_code, 403)
            self.assertEqual(member.post(route, json=dict(body, page=2)).status_code, 400)
            self.assertEqual(member.post(base + '/issues', json=dict(body, assignee='architect', instruction='x')).status_code, 400)
            result = member.post(route, json=body)
            self.assertEqual(result.status_code, 200, result.text)
            item = result.json()
            path = '/api/markups/' + item['id']
            self.assertEqual(item['author'], 'architect')
            self.assertEqual(owner.get(base + '/workspace').json()['markups'], [item])
            self.assertEqual(owner.get(base + '/issues').json(), [])
            self.assertEqual(member.get('/api/my-work').json(), [])
            self.assertEqual(owner.get('/api/notifications').json(), [])
            patch = dict(version=0, shape=body['shape'], instruction='Check this')
            self.assertEqual(owner.patch(path, json=patch).status_code, 403)
            self.assertEqual(member.patch(path, json=patch).status_code, 200)
            self.assertEqual(member.patch(path, json=patch).status_code, 409)
            self.assertEqual(owner.get(route).json()[0]['instruction'], 'Check this')
            self.assertEqual(owner.request('DELETE', path, json={'version': 1}).status_code, 403)
            self.assertEqual(member.request('DELETE', path, json={'version': 1}).status_code, 200)
            self.assertTrue(owner.get(route + '?id=' + item['id']).json()[0]['deleted_at'])
            self.assertEqual(owner.get(route).json(), [])
            buf = io.BytesIO()
            Image.new('RGB', (6, 5), 'blue').save(buf, 'JPEG')
            payload = dict(body, shape=dict(kind='image', points=points), image=base64.b64encode(buf.getvalue()).decode())
            image = member.post(route, json=payload).json()
            url = '/api/markups/' + image['id'] + '/image'
            self.assertEqual(owner.get(url).content, buf.getvalue())
            self.assertEqual(outside.get(url).status_code, 403)
            revision = '/api/revisions/' + data['revision']
            self.assertEqual(owner.get(revision + '/export').status_code, 200)
            self.assertEqual(owner.get(revision + '/original').content, original)

    def test_full_markup_round_trip_and_export(self):
        with tempfile.TemporaryDirectory() as folder:
            app = create_app(folder, ACCOUNTS)
            owner, employee, outsider = (client(app, name) for name in ('ceo', 'architect', 'outsider'))
            original = pdf('Vector original')
            data = owner.post('/api/upload?title=Plan&member=architect', content=original).json()
            revision = data['revision']
            route = '/api/documents/' + data['document'] + '/issues'
            body = dict(revision=revision, page=1, assignee='architect', instruction='Check drawing')
            points = [{'x': .25, 'y': .25}, {'x': .42, 'y': .42}, {'x': .6, 'y': .15}, {'x': .77, 'y': .4}]
            invalid = {'kind': 'region', 'sheet': 2, 'points': points[:2]}
            self.assertEqual(owner.post(route, json=dict(body, shape=invalid)).status_code, 400)
            kinds = PAIR | PATH | SINGLE | {'bezier', 'arc', 'cloudCallout'}
            for kind in sorted(kinds):
                count = 1 if kind in SINGLE else 2 if kind in PAIR else 3 if kind != 'bezier' else 4
                shape = dict(kind=kind, points=points[:count], label='Хана', locked=False)
                if kind == 'brush':
                    shape['pressure'] = [.1, .55, .95]
                if kind == 'region':
                    shape['sheet'] = 1
                if kind == 'polygon':
                    shape['rings'] = [3]
                if kind == 'dimension':
                    shape['scale'] = 100
                if kind == 'hyperlink':
                    shape['url'] = 'https://example.org/plan'
                if kind == 'rect':
                    shape.update(angle=28, flip=True)
                payload = dict(body, shape=shape)
                if kind == 'image':
                    buf = io.BytesIO()
                    Image.new('RGB', (8, 10), 'blue').save(buf, format='JPEG')
                    payload['image'] = base64.b64encode(buf.getvalue()).decode()
                result = owner.post(route, json=payload)
                self.assertEqual(result.status_code, 200, (kind, result.text))
                issue = result.json()
                path = '/api/issues/' + issue['id']
                if kind == 'image':
                    shape['image'] = issue['shape']['image']
                    url = path + '/attachments/' + shape['image'] + '?inline'
                    self.assertEqual(employee.get(url).content, buf.getvalue())
                    self.assertIn(outsider.get(url).status_code, [403, 404])
                self.assertEqual(employee.get(path).json()['shape'], shape)
                edit = dict(version=0, instruction='Updated', shape=shape)
                self.assertEqual(owner.patch(path + '/markup', json=edit).status_code, 200)
                self.assertEqual(owner.patch(path + '/markup', json=edit).status_code, 409)
            root = '/api/revisions/' + revision
            response = employee.get(root + '/export')
            self.assertEqual(response.status_code, 200, response.content[:200])
            reader = PdfReader(io.BytesIO(response.content))
            self.assertIn('Vector original', reader.pages[0].extract_text())
            self.assertEqual(len(reader.pages[0]['/Annots']), len(kinds) + 2)
            self.assertEqual(len(reader.outline), 1)
            self.assertEqual(employee.get(root + '/original').content, original)
