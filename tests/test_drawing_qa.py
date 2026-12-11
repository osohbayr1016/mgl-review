from contextlib import closing
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event
from time import monotonic, sleep
import unittest

from fastapi.testclient import TestClient
from PIL import Image, ImageDraw
from pypdf import PdfReader, PdfWriter
import pypdfium2 as pdfium
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen import canvas

from engine.drawing_qa import analyze
from review.app import create_app
from review.resources import Renderer, RenderFailure
from scripts.drawing_qa_demo import corrected, demo, drawing


ACCOUNTS = {name: {'role': role, 'token': f'fixture-token-for-{name}'} for name, role in
            [('reviewer', 'reviewer'), ('member', 'employee'), ('private', 'reviewer')]}
REQ = {'X-MGL-Review': '1'}


def labeled(lines, rotation=0):
    return lines, (600, 400), rotation, ((45, 30), (550, 380))


def analyze_bytes(content, folder):
    source, manifest, report, cancel = (folder / name for name in ['drawing.pdf', 'manifest.json', 'qa.json', 'cancel'])
    source.write_bytes(content)
    digest = sha256(content).hexdigest()
    manifest.write_text(json.dumps({'source_sha256': digest}))
    outcome = analyze(source, manifest, report, cancel)
    assert source.read_bytes() == content
    return outcome, json.loads(report.read_text(encoding='utf-8')) if report.exists() else None


class NativeRules(unittest.TestCase):
    def test_demo_ground_truth_and_stable_ids(self):
        with TemporaryDirectory() as tmp:
            folder = Path(tmp)
            status, first = analyze_bytes(demo(), folder)
            self.assertEqual(status, 'ready')
            self.assertEqual(first['coverage'], 'partial')
            self.assertCountEqual([(i['page'], i['rule']) for i in first['findings']], [
                (1, 'nonpositive_dimension'), (1, 'duplicate_sheet_id'), (2, 'duplicate_sheet_id'),
                (1, 'inconsistent_sheet_title'), (2, 'inconsistent_sheet_title'),
                (1, 'inconsistent_sheet_revision'), (2, 'inconsistent_sheet_revision'),
                (3, 'missing_sheet_id'), (4, 'empty_page'),
            ])
            self.assertEqual(analyze_bytes(demo(), folder)[1], first)
            self.assertEqual(analyze_bytes(corrected(), folder)[1]['findings'], [])

    def test_ordered_reference_guard_and_unsupported_dimensions(self):
        sheets = [labeled(['SHEET ID: A-101', 'SEE SHEET: A-999', 'DIMENSION: -12 ft',
                           'DIMENSION: 20 mm', 'SLOPE: -1', 'TITLE: First', 'TITLE: Second']),
                  labeled(['SHEET ID: A-202', 'SEE SHEET: A-101', 'REVISION: A', 'REVISION: B'])]
        with TemporaryDirectory() as tmp:
            folder = Path(tmp)
            report = analyze_bytes(drawing(sheets), folder)[1]
            self.assertEqual(report['coverage'], 'complete')
            self.assertCountEqual([(i['page'], i['rule']) for i in report['findings']], [
                (1, 'unresolved_sheet_reference'), (1, 'conflicting_title'), (1, 'conflicting_title'),
                (2, 'conflicting_revision'), (2, 'conflicting_revision'),
            ])
            limited = analyze_bytes(drawing(sheets + [labeled(['Unlabeled sheet'])]), folder)[1]
            self.assertEqual(limited['coverage'], 'partial')
            self.assertNotIn('unresolved_sheet_reference', [i['rule'] for i in limited['findings']])

    def test_rotated_crop_regions_cover_the_rendered_glyphs(self):
        content = drawing([labeled(['SHEET ID:'], angle) for angle in (0, 90, 180, 270)])
        with TemporaryDirectory() as tmp:
            report = analyze_bytes(content, Path(tmp))[1]
        self.assertEqual(len(report['findings']), 4)
        with pdfium.PdfDocument(content) as doc:
            for item in report['findings']:
                with self.subTest(page=item['page']), closing(doc[item['page']-1]) as page:
                    with closing(page.render(scale=1)) as bitmap:
                        image = bitmap.to_pil().convert('L')
                    glyphs = image.point(lambda v: 255 if v < 100 else 0).getbbox()
                    self.assertIsNotNone(glyphs)
                    width, height = image.size
                    x0, y0, x1, y1 = item['region']
                    a, b, c, d = glyphs
                    for measured, expected in zip((x0*width, y0*height, x1*width, y1*height), (a, b, c, d)):
                        self.assertAlmostEqual(measured, expected, delta=2)

    def test_scan_is_reported_as_unavailable_instead_of_empty(self):
        image = Image.new('RGB', (250, 150), 'white')
        ImageDraw.Draw(image).text((20, 20), 'SHEET ID: A-101', fill='black')
        buffer = BytesIO()
        pdf = canvas.Canvas(buffer, invariant=True)
        pdf.drawImage(ImageReader(image), 0, 0)
        pdf.showPage()
        pdf.save()
        with TemporaryDirectory() as folder:
            report = analyze_bytes(buffer.getvalue(), Path(folder))[1]
        self.assertEqual(report['pages'][0]['status'], 'text_unavailable')
        self.assertEqual(report['findings'], [])
        self.assertEqual(report['coverage'], 'partial')


class FailFirstRenderer(Renderer):
    def __init__(self):
        super().__init__()
        self.before_failure = Event()
        self.release = Event()

    def run(self, operation, *args):
        if operation == 'drawing_qa' and not self.before_failure.is_set():
            self.before_failure.set()
            if not self.release.wait(5):
                raise AssertionError('QA cancellation test did not unblock worker')
            raise RenderFailure('Simulated worker timeout')
        return super().run(operation, *args)


class QAAPI(unittest.TestCase):
    def open(self, renderer=None):
        temp = self.enterContext(TemporaryDirectory())
        self.root = Path(temp)
        self.app = create_app(self.root, ACCOUNTS, renderer=renderer)
        self.client = self.enterContext(TestClient(self.app, headers=REQ))
        self.login(self.client, 'reviewer')

    def login(self, client, name):
        self.assertEqual(client.post('/api/login', json={'id': name, 'token': ACCOUNTS[name]['token']}).status_code, 200)

    def upload(self, content, document=None):
        response = self.client.post('/api/upload', params=({'doc': document} if document else
                                    {'title': 'Synthetic drawing', 'member': 'member'}), content=content)
        self.assertEqual(response.status_code, 200, response.text)
        data = response.json()
        return data['document'], '/api/revisions/' + data['revision']

    def wait(self, path):
        deadline = monotonic()+12
        while monotonic() < deadline:
            response = self.client.get(path)
            self.assertEqual(response.status_code, 200, response.text)
            state = response.json()
            if state['status'] not in ('queued', 'running', 'canceling'):
                return state
            sleep(.015)
        self.fail('QA job did not finish')

    def test_upload_engine_report_decision_export_and_permissions(self):
        self.open()
        document, revision = self.upload(demo())
        path = revision+'/qa'
        self.assertEqual(self.client.get(path).json(), {'status': 'not_run'})
        self.assertEqual(self.client.get(path+'/export?format=pdf').status_code, 409)
        self.assertEqual(self.client.post(path).status_code, 202)
        report = self.wait(path)
        self.assertEqual(report['status'], 'ready')
        self.assertEqual(report['report']['source_sha256'], sha256(demo()).hexdigest())
        self.assertEqual(self.client.post(path).status_code, 200)
        issue = report['report']['findings'][0]
        decision = path+'/findings/'+issue['id']
        employee = TestClient(self.app, headers=REQ)
        self.login(employee, 'member')
        self.assertEqual(employee.get(path).status_code, 200)
        body = {'status': 'accepted', 'version': 0, 'comment': '=SUM(1,2)'}
        self.assertEqual(employee.put(decision, json=body).status_code, 403)
        self.assertEqual(self.client.put(decision, json=body).json()['version'], 1)
        self.assertEqual(self.client.put(decision, json=body).status_code, 409)
        self.assertEqual(self.client.put(decision, json={**body, 'version': True}).status_code, 422)
        self.assertIn("'=SUM(1,2)", self.client.get(path+'/export?format=csv').text)
        pdf = self.client.get(path+'/export?format=pdf')
        self.assertEqual(pdf.status_code, 200, pdf.text if pdf.status_code != 200 else '')
        self.assertEqual(len(PdfReader(BytesIO(pdf.content)).pages), 4)
        self.assertTrue(PdfReader(BytesIO(pdf.content)).pages[0]['/Annots'])
        self.assertEqual(self.client.get(revision+'/original').content, demo())
        self.assertEqual(TestClient(self.app).get(path).status_code, 401)
        private = TestClient(self.app, headers=REQ)
        self.login(private, 'private')
        for endpoint in ('', '/export?format=csv', '/compare?previous='+revision.split('/')[-1]):
            self.assertEqual(private.get(path+endpoint).status_code, 403)
        self.assertEqual(private.post(path).status_code, 403)
        self.assertEqual(private.put(decision, json=body).status_code, 403)

        _, after = self.upload(corrected(), document)
        self.assertEqual(self.client.post(after+'/qa').status_code, 202)
        self.assertEqual(self.wait(after+'/qa')['status'], 'ready')
        comparison = self.client.get(after+'/qa/compare', params={'previous': revision.split('/')[-1]}).json()
        self.assertEqual(comparison['scope'], 'native_text')
        self.assertIn({'sheet_id': 'a-101', 'before': [1, 2], 'after': [2], 'status': 'ambiguous'},
                      comparison['sheets'])
        wrong_doc = self.upload(demo())[1].split('/')[-1]
        self.assertEqual(self.client.get(after+'/qa/compare', params={'previous': wrong_doc}).status_code, 403)

    def test_cancel_deduplicated_job_and_real_worker_retry(self):
        renderer = FailFirstRenderer()
        self.open(renderer)
        self.addCleanup(renderer.release.set)
        _, rev = self.upload(corrected())
        path = rev+'/qa'
        first = self.client.post(path).json()
        self.assertTrue(renderer.before_failure.wait(5))
        self.assertEqual(self.client.post(path).json()['id'], first['id'])
        self.assertEqual(self.client.delete(path).json()['status'], 'canceling')
        self.assertEqual(self.client.post(path).status_code, 409)
        renderer.release.set()
        self.assertEqual(self.wait(path)['status'], 'canceled')
        self.assertNotEqual(self.client.post(path).json()['id'], first['id'])
        self.assertEqual(self.wait(path)['status'], 'ready')
        self.assertGreaterEqual(renderer.snapshot()['completed'], 2)

    def test_corrupt_and_encrypted_ingest_cleanup_and_qa_page_budget(self):
        self.open()
        writer = PdfWriter(clone_from=PdfReader(BytesIO(demo())))
        for password in ('', 'fixture-password'):
            writer.encrypt(password)
            encrypted = BytesIO()
            writer.write(encrypted)
            response = self.client.post('/api/upload?title=Encrypted', content=encrypted.getvalue())
            self.assertEqual(response.status_code, 400)
            self.assertIn('Encrypted', response.json()['detail'])
        response = self.client.post('/api/upload?title=Corrupt', content=b'%PDF-1.7\ninvalid')
        self.assertEqual(response.status_code, 400)
        self.assertIn('Malformed', response.json()['detail'])
        self.assertEqual(list((self.root/'revisions').iterdir()), [])
        _, rev = self.upload(drawing([([], (100, 100), 0, None)]*201))
        self.assertEqual(self.client.post(rev+'/qa').status_code, 202)
        self.assertEqual(self.wait(rev+'/qa')['status'], 'page_limit')
        self.assertEqual(self.client.get(rev+'/manifest').json()['total_pages'], 201)


if __name__ == '__main__':
    unittest.main()
