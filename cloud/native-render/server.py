"""Private container HTTP service. Admission and revision access live in Pages."""
from collections import OrderedDict
from http.server import BaseHTTPRequestHandler, HTTPServer
from io import BytesIO
import json
import math
from multiprocessing import get_context
import os
from pathlib import Path
import re
from tempfile import TemporaryDirectory
from urllib.parse import parse_qs, urlsplit

MIB = 1024 ** 2
SOURCE_LIMIT = 2048 * MIB
PART_LIMIT = 16 * MIB
CACHE_LIMIT = 48 * MIB
RENDER_TIMEOUT = 24
PDF_ID = re.compile(r'[a-f0-9]{32}')


def prepare_sheet(page, user_unit, render_region, page_budget=6 * MIB + 256 * 1024, reduced=False):
    view = list(page.get_bbox())
    rotation = page.get_rotation()
    width, height = (view[2] - view[0]) * user_unit, (view[3] - view[1]) * user_unit
    if rotation in (90, 270):
        width, height = height, width
    if not all(math.isfinite(n) and 0 < n <= 100000 for n in (width, height)):
        raise ValueError('Invalid sheet size')
    geometry = dict(width=width, height=height, view=view, rotation=rotation)
    from PIL import Image

    sides = (1024, 768, 512, 256) if reduced else (2048, 1536, 1024, 768, 512, 256)
    for side in sides:
        scale = min(16, (side - 0.000001) / max(width, height))
        region = dict(width=math.ceil(width * scale), height=math.ceil(height * scale), offset=[0, 0])
        fit = render_region(page, geometry, scale, region)
        if len(fit) > min(6 * MIB, page_budget):
            continue
        with Image.open(BytesIO(fit)) as image, BytesIO() as output:
            image.thumbnail((192, 192), Image.Resampling.LANCZOS)
            image.save(output, format='PNG')
            thumb = output.getvalue()
        if len(thumb) <= 256 * 1024 and len(fit) + len(thumb) <= page_budget:
            geometry = json.dumps([width, height, scale], separators=(',', ':'))
            return geometry, len(fit).to_bytes(4, 'big') + fit + thumb
    raise ValueError('Sheet exceeds preview budget')


def run_renderer(connection, filename):
    if os.name == 'posix':
        import resource
        budget = 2560 * MIB
        resource.setrlimit(resource.RLIMIT_AS, (budget, budget))
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    import pypdfium2 as pdfium
    from pypdf.errors import PdfReadError
    from engine.region import render_region
    from engine.sheet_names import sheet_name

    with pdfium.PdfDocument(filename) as pdf, open(filename, 'rb') as metadata:
        previous, page = None, None
        reader = None
        while True:
            try:
                job = connection.recv()
            except EOFError:
                return
            try:
                if len(pdf) != job['pages']:
                    raise ValueError('Revision page count differs')
                if previous != job['page']:
                    if page:
                        page.close()
                    page = pdf[job['page'] - 1]
                    previous = job['page']
                if job.get('names_only'):
                    connection.send_bytes(json.dumps(sheet_name(page)).encode('ascii'))
                elif job.get('prepare'):
                    from pypdf import PdfReader
                    if reader is None:
                        reader = PdfReader(metadata)
                    if len(reader.pages) != job['pages']:
                        raise ValueError('Sheet geometry could not be verified')
                    unit = float(reader.pages[job['page'] - 1].user_unit)
                    header, payload = prepare_sheet(page, unit, render_region, job['page_budget'], job['reduced'])
                    # Retry a failed preview without optional text extraction.
                    if not job['reduced']:
                        header = json.dumps([*json.loads(header), sheet_name(page)], separators=(',', ':'))
                    connection.send_bytes(header.encode('ascii') + b'\n' + payload)
                else:
                    connection.send_bytes(render_region(page, job['geometry'], job['scale'], job['region']))
            except (KeyError, IndexError, ValueError, RuntimeError, PdfReadError, pdfium.PdfiumError):
                connection.send_bytes(b'')


class Renderer:
    def __init__(self, directory):
        self.source = Path(directory, 'source.pdf')
        self.partial = Path(directory, 'partial.pdf')
        self.revision = None
        self.pending = None
        self.process = self.pipe = None
        self.images = OrderedDict()
        self.cached_bytes = 0

    def stop_child(self):
        if self.process:
            if self.process.is_alive():
                self.process.kill()
            self.process.join()
            self.process.close()
            self.pipe.close()
            self.process = self.pipe = None

    def append(self, revision, offset, length, total, body):
        if offset == 0:
            self.pending = None
        elif self.pending != (revision, total, offset):
            raise ValueError('Unexpected source part')
        with self.partial.open('r+b' if offset else 'wb') as file:
            file.seek(offset)
            file.truncate()
            remaining = length
            while remaining:
                block = body.read(min(256 * 1024, remaining))
                if not block:
                    raise EOFError('Incomplete source part')
                file.write(block)
                remaining -= len(block)
        self.pending = (revision, total, offset + length)
        if offset + length == total:
            self.stop_child()
            self.partial.replace(self.source)
            self.revision, self.pending = revision, None
            self.images.clear()
            self.cached_bytes = 0

    def render(self, job, key):
        if key in self.images:
            self.images.move_to_end(key)
            return self.images[key], True
        if not self.process:
            context = get_context('spawn')
            self.pipe, child = context.Pipe()
            self.process = context.Process(target=run_renderer, args=(child, self.source), daemon=True)
            self.process.start()
            child.close()
        try:
            self.pipe.send(job)
            if not self.pipe.poll(38 if job.get('reduced') else RENDER_TIMEOUT):
                raise TimeoutError()
            png = self.pipe.recv_bytes(maxlength=17 * MIB)
        except (TimeoutError, OSError, EOFError):
            self.stop_child()
            raise
        if not png:
            raise ValueError('Sheet could not be rendered')
        while self.images and self.cached_bytes + len(png) > CACHE_LIMIT:
            _, old = self.images.popitem(last=False)
            self.cached_bytes -= len(old)
        self.images[key] = png
        self.cached_bytes += len(png)
        return png, False


class Handler(BaseHTTPRequestHandler):
    def setup(self):
        self.request.settimeout(30)
        super().setup()

    def log_message(self, *_):
        pass  # Avoid recording private revision identifiers.

    def respond(self, status, body=b'', media='text/plain', cache=None, headers=None):
        self.send_response(status)
        self.send_header('Content-Type', media)
        self.send_header('Content-Length', str(len(body)))
        if cache:
            self.send_header('X-Render-Cache', cache)
        for name, value in (headers or {}).items():
            self.send_header(name, value)
        self.end_headers()
        if body and self.command != 'HEAD':
            self.wfile.write(body)

    def endpoint(self, prefix):
        parsed = urlsplit(self.path)
        revision = parsed.path.removeprefix(prefix)
        if not parsed.path.startswith(prefix) or not PDF_ID.fullmatch(revision):
            raise ValueError('Invalid revision')
        return revision, parse_qs(parsed.query)

    def do_HEAD(self):
        if self.path == '/health':
            return self.respond(200, headers={'X-Review-Prepared': '1', 'X-Review-Sheet-Names': '1'})
        try:
            revision, _ = self.endpoint('/source/')
            renderer = self.server.renderer
            pending = renderer.pending
            headers = {'X-Source-Offset': str(pending[2])} if pending and pending[0] == revision else None
            self.respond(200 if revision == renderer.revision else 404, headers=headers)
        except ValueError:
            self.respond(404)

    def do_PUT(self):
        try:
            revision, query = self.endpoint('/source/')
            length = int(self.headers.get('Content-Length', '0'))
            offset, total = int(query['offset'][0]), int(query['total'][0])
            if not 0 < length <= PART_LIMIT or not 0 <= offset < offset + length <= total <= SOURCE_LIMIT:
                raise ValueError('Invalid source length')
            self.server.renderer.append(revision, offset, length, total, self.rfile)
        except (ValueError, KeyError, EOFError, OSError):
            return self.respond(400)
        self.respond(204)

    def do_POST(self):
        try:
            prepared = self.path.startswith('/prepare/')
            names = self.path.startswith('/sheet-name/')
            revision, _ = self.endpoint('/sheet-name/' if names else '/prepare/' if prepared else '/render/')
            if revision != self.server.renderer.revision:
                return self.respond(404)
            length = int(self.headers.get('Content-Length', '0'))
            if not 0 < length <= 2048:
                raise ValueError('Invalid render request')
            job = json.loads(self.rfile.read(length))
            if names:
                if not 1 <= job['page'] <= job['pages'] <= 200:
                    raise ValueError('Invalid sheet')
                job = {'page': job['page'], 'pages': job['pages'], 'names_only': True}
            elif prepared:
                if not 1 <= job['page'] <= job['pages'] <= 200:
                    raise ValueError('Invalid sheet')
                page_budget = job.get('pageBudget', 6 * MIB + 256 * 1024)
                reduced = job.get('reduced', False)
                if type(page_budget) is not int or not 320 * 1024 <= page_budget <= 6 * MIB + 256 * 1024 or type(reduced) is not bool:
                    raise ValueError('Invalid preview budget')
                job = {'page': job['page'], 'pages': job['pages'], 'prepare': True,
                       'page_budget': page_budget, 'reduced': reduced}
            elif 'prepare' in job or 'names_only' in job:
                raise ValueError('Invalid render request')
            key = json.dumps(job, sort_keys=True, separators=(',', ':'))
            png, cached = self.server.renderer.render(job, key)
        except (KeyError, ValueError, TypeError):
            return self.respond(422)
        except (TimeoutError, OSError, EOFError):
            return self.respond(503)
        cache = 'hit' if cached else 'miss'
        if names:
            return self.respond(200, png, 'application/json', cache)
        if prepared:
            geometry, payload = png.split(b'\n', 1)
            return self.respond(200, payload, 'application/octet-stream', cache,
                                {'X-Review-Geometry': geometry.decode('ascii')})
        self.respond(200, png, 'image/png', cache)


def main():
    with TemporaryDirectory(prefix='mgl-render-') as directory, HTTPServer(
            (os.environ.get('RENDER_HOST', '127.0.0.1'), int(os.environ.get('RENDER_PORT', '8080'))), Handler) as server:
        server.renderer = Renderer(directory)
        try:
            server.serve_forever()
        finally:
            server.renderer.stop_child()


if __name__ == '__main__':
    main()
