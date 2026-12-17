import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { deflateSync } from 'node:zlib';
import { chromium } from 'playwright';

const root = new URL('../', import.meta.url);
const variants = process.argv.slice(2).map(path => resolve(path));
assert.equal(variants.length, 2, 'Pass the previous and new Pages dist directories');
const paths = Number(process.env.MGL_NATIVE_SMOKE_PATHS ?? 1450000);
const zoomRetry = process.env.MGL_ZOOM_RETRY === '1';
const attempts = [[], []];
const revision = 'c'.repeat(32);
const types = { '.mjs': 'text/javascript', '.wasm': 'application/wasm' };

function fixture() {
  const content = '0 0 1 rg 10 20 600 400 re f\n' +
    'q 1 0 0 1 30 44 cm 1 w 0 G 0 0 m 2 2 l S Q\n'.repeat(paths) +
    '1 0 0 rg 310 240 200 80 re f\n';
  const compressed = deflateSync(content);
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 750 520] /CropBox [10 20 610 420] /Rotate 90 /UserUnit 2 /Contents 4 0 R >>',
    Buffer.concat([Buffer.from(`<< /Length ${compressed.length} /Filter /FlateDecode >>\nstream\n`),
      compressed, Buffer.from('\nendstream')])
  ];
  const data = [Buffer.from('%PDF-1.7\n')], offsets = ['0000000000 65535 f \n'];
  let length = data[0].length;
  for (const [index, object] of objects.entries()) {
    const bytes = Buffer.concat([Buffer.from(`${index + 1} 0 obj\n`), Buffer.from(object), Buffer.from('\nendobj\n')]);
    offsets.push(`${String(length).padStart(10, '0')} 00000 n \n`);
    data.push(bytes);
    length += bytes.length;
  }
  data.push(Buffer.from(`xref\n0 ${offsets.length}\n${offsets.join('')}trailer\n<< /Root 1 0 R /Size ${offsets.length} >>\nstartxref\n${length}\n%%EOF\n`));
  return Buffer.concat(data);
}

const listener = createServer().listen(0, '127.0.0.1');
await once(listener, 'listening');
const port = listener.address().port;
await new Promise(resolve => listener.close(resolve));
const python = process.env.MGL_RENDER_PYTHON || 'python';
const nativeOrigin = `http://127.0.0.1:${port}`;
const native = spawn(python, ['cloud/native-render/server.py'], { cwd: root, windowsHide: true,
  env: { ...process.env, RENDER_PORT: String(port), PYTHONPATH: resolve('.') }, stdio: ['ignore', 'inherit', 'inherit'] });

const pdf = fixture();
if (process.env.MGL_NATIVE_FIXTURE_PATH) await writeFile(process.env.MGL_NATIVE_FIXTURE_PATH, pdf);
const observations = [];
const original = `/api/revisions/${revision}/original`, raster = `/api/revisions/${revision}/raster`;
let stageMs;
const server = createServer(async (request, response) => {
  const { pathname } = new URL(request.url, 'http://localhost');
  if (pathname === '/') return response.end('<!doctype html><title>Native renderer smoke</title>');
  if (pathname === original) {
    const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range);
    if (!range) return response.writeHead(416).end();
    const [, first, last] = range.map(Number);
    return response.writeHead(206, { 'Content-Range': `bytes ${first}-${last}/${pdf.length}` }).end(pdf.subarray(first, last + 1));
  }
  if (pathname === raster) {
    try {
      assert.equal(request.headers['x-mgl-review'], '1');
      const start = performance.now();
      if (zoomRetry) {
        const calls = attempts[Number(request.headers['x-review-test-variant'])];
        calls.push(start);
        if (calls.length === 1) return response.writeHead(503, { 'Retry-After': '1' }).end();
        if (calls.length === 2) return response.writeHead(502).end();
      }
      if (!(await fetch(`${nativeOrigin}/source/${revision}`, { method: 'HEAD' })).ok) {
        const staged = await fetch(`${nativeOrigin}/source/${revision}?offset=0&total=${pdf.length}`, { method: 'PUT', body: pdf });
        assert.equal(staged.status, 204);
        stageMs = Math.round(performance.now() - start);
      }
      const parts = [];
      for await (const chunk of request) parts.push(chunk);
      const job = JSON.parse(Buffer.concat(parts));
      const result = await fetch(`${nativeOrigin}/render/${revision}`, { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...job, pages: 1 }) });
      const bytes = Buffer.from(await result.arrayBuffer());
      observations.push({ status: result.status, cache: result.headers.get('x-render-cache'),
        nativeMs: Math.round(performance.now() - start), bytes: bytes.length });
      return response.writeHead(result.status, { 'Content-Type': result.headers.get('content-type') }).end(bytes);
    } catch (error) {
      console.error(error);
      return response.writeHead(503).end();
    }
  }
  const directory = variants[Number(request.headers['x-review-test-variant'])];
  const filename = resolve(directory, pathname.slice(1));
  if (!filename.startsWith(directory + sep)) return response.writeHead(404).end();
  try { response.writeHead(200, { 'Content-Type': types[extname(filename)] }).end(await readFile(filename)); }
  catch { response.writeHead(404).end(); }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
let browser;
try {
  for (let attempt = 0; ; attempt++) {
    try { if ((await fetch(`${nativeOrigin}/health`, { method: 'HEAD' })).ok) break; }
    catch { /* wait for Python to listen */ }
    assert(attempt < 49 && native.exitCode === null, 'Native renderer failed to listen');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined) });
  for (let index = 0; index < variants.length; index++) {
    const context = await browser.newContext({ extraHTTPHeaders: { 'X-Review-Test-Variant': String(index) } });
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await page.evaluate(async ({ bytes, revision, candidate }) => {
      const viewer = await import('/static/browser-pdf.mjs');
      const start = performance.now();
      await viewer.manifest(revision, { bytes, total_pages: 1 });
      const sheet = await viewer.sheet(revision, 1);
      const signal = new AbortController().signal;
      const tile = async (level, x, y) => {
        const canvas = document.createElement('canvas');
        await viewer.tile(revision, 1, sheet.levels[level], x, y, canvas, signal);
        return canvas;
      };
      let overview;
      try { overview = await tile(0, 0, 0); }
      catch (error) { return { error: error.message, timeMs: Math.round(performance.now() - start) }; }
      if (!candidate) return { timeMs: Math.round(performance.now() - start) };
      const firstVisibleMs = Math.round(performance.now() - start);
      const sample = (canvas, x, y) => Array.from(canvas.getContext('2d').getImageData(x, y, 1, 1).data);
      const detail = await tile(2, 1, 1);
      const cached = await tile(2, 1, 1);
      return { firstVisibleMs, overview: sample(overview, 120, 195), detail: sample(detail, 20, 300),
        cached: sample(cached, 20, 300), geometry: [sheet.width, sheet.height] };
    }, { bytes: pdf.length, revision, candidate: index === 1 });
    console.log(JSON.stringify({ variant: index, paths, ...result, ...(index ? { stageMs, observations } : {}) }));
    if (index === 0) assert.match(result.error, zoomRetry ? /rendering server is busy/ : /PDFium memory budget exceeded/);
    else {
      if (zoomRetry) {
        const [first, second, third] = attempts[1];
        assert.equal(attempts[0].length, 1);
        assert.equal(attempts[1].length, 5);
        assert(second - first >= 950 && third - second >= 1950, 'Expected increasing backoff');
        console.log('PASS native retry intervals (ms)', Math.round(second - first), Math.round(third - second));
      }
      assert.deepEqual(result.geometry, [800, 1200]);
      assert.deepEqual(result.overview, [255, 0, 0, 255]);
      assert.deepEqual(result.detail, result.overview);
      assert.deepEqual(result.cached, result.detail);
      assert.deepEqual(observations.map(item => [item.status, item.cache]), [[200, 'miss'], [200, 'miss'], [200, 'hit']]);
    }
    await context.close();
  }
} finally {
  await browser?.close();
  native.kill();
  server.close();
}
