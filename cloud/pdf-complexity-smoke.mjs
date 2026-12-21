import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { deflateSync } from 'node:zlib';
import { chromium } from 'playwright';

const roots = process.argv.slice(2).map(directory => resolve(directory));
assert.equal(roots.length, 2, 'Pass the baseline and candidate Pages dist directories');
const types = { '.mjs': 'text/javascript', '.wasm': 'application/wasm' };
const csp = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; img-src 'self' blob:";

function fixture() {
  const background = '0 0 1 rg 10 20 600 400 re f\n';
  const marks = '1 0 0 rg 310 240 200 80 re f\n0 1 0 rg 210 30 70 100 re f';
  const commands = Array.from({ length: 125001 }, (_, index) => {
    const x = 12 + index % 180;
    const y = 25 + index % 365;
    return `q 1 0 0 1 ${x} ${y} cm 0.4 w 0.2 0.3 0.5 RG 0 0 m 16 8 l S Q\n`;
  });
  const geometry = '/MediaBox [0 0 750 520] /CropBox [10 20 610 420] /Rotate 90 /UserUnit 2';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 2 /Kids [3 0 R 5 0 R] >>',
    `<< /Type /Page /Parent 2 0 R ${geometry} /Contents 4 0 R >>`,
    background + commands.join('') + marks,
    `<< /Type /Page /Parent 2 0 R ${geometry} /Contents 6 0 R >>`,
    background + marks
  ];
  const pdf = [Buffer.from('%PDF-1.7\n')];
  const xref = ['0000000000 65535 f \n'];
  let length = pdf[0].length;
  for (const [index, object] of objects.entries()) {
    let body = Buffer.from(object);
    if (index === 3 || index === 5) {
      const stream = deflateSync(body);
      body = Buffer.concat([
        Buffer.from(`<< /Length ${stream.length} /Filter /FlateDecode >>\nstream\n`), stream, Buffer.from('\nendstream')
      ]);
    }
    xref.push(`${String(length).padStart(10, '0')} 00000 n \n`);
    const entry = Buffer.concat([Buffer.from(`${index + 1} 0 obj\n`), body, Buffer.from('\nendobj\n')]);
    pdf.push(entry);
    length += entry.length;
  }
  pdf.push(Buffer.from(`xref\n0 ${xref.length}\n${xref.join('')}trailer\n<< /Root 1 0 R /Size ${xref.length} >>\nstartxref\n${length}\n%%EOF\n`));
  return Buffer.concat(pdf);
}

const pdf = fixture();
const server = createServer(async (request, response) => {
  const { pathname } = new URL(request.url, 'http://localhost');
  if (pathname === '/') return response.writeHead(200, { 'Content-Type': 'text/html', 'Content-Security-Policy': csp })
    .end('<!doctype html><title>Complex sheet test</title><img id="thumb">');
  if (/^\/api\/revisions\/[^/]+\/original$/.test(pathname)) {
    if (!request.headers.cookie?.includes('fixture=allowed')) return response.writeHead(401).end();
    const match = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range);
    if (!match) return response.writeHead(416).end();
    const [, first, last] = match.map(Number);
    return response.writeHead(206, { 'Content-Type': 'application/pdf', 'Content-Range': `bytes ${first}-${last}/${pdf.length}` })
      .end(pdf.subarray(first, last + 1));
  }
  const root = roots[Number(request.headers['x-review-test-variant'] ?? 0)];
  const filename = resolve(root, pathname.slice(1));
  if (!filename.startsWith(root + sep)) return response.writeHead(404).end();
  try {
    const bytes = await readFile(filename);
    response.writeHead(200, { 'Content-Type': types[extname(filename)] ?? 'application/octet-stream', 'Content-Security-Policy': csp }).end(bytes);
  } catch { response.writeHead(404).end(); }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
let browser;
try {
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined) });
  for (let variant = 0; variant < roots.length; variant++) {
    const origin = `http://127.0.0.1:${server.address().port}`;
    const context = await browser.newContext({ extraHTTPHeaders: { 'X-Review-Test-Variant': String(variant) } });
    await context.addCookies([{ url: origin, name: 'fixture', value: 'allowed', httpOnly: true }]);
    const page = await context.newPage();
    page.on('pageerror', error => console.error('Browser:', error));
    const workers = [];
    page.on('worker', worker => workers.push(new URL(worker.url()).pathname));
    await page.goto(origin);
    const result = await page.evaluate(async ({ bytes, candidate }) => {
      const renderer = await import('/static/browser-pdf.mjs');
      const id = 'fixture', stored = { bytes, total_pages: 2 };
      const started = performance.now();
      await renderer.manifest(id, stored);
      const spec = await renderer.sheet(id, 1);
      const render = (number, level, x, y) => {
        const canvas = document.createElement('canvas');
        return renderer.tile(id, number, level, x, y, canvas, new AbortController().signal).then(() => canvas);
      };
      const sample = (canvas, x, y) => Array.from(canvas.getContext('2d').getImageData(x, y, 1, 1).data);
      const outline = await render(1, spec.levels[0], 0, 0).catch(error => ({ error: error.message }));
      const firstVisibleMs = Math.round(performance.now() - started);
      if (outline.error || !candidate) return { ...outline, firstVisibleMs };
      const detailStarted = performance.now();
      const level = spec.levels[2];
      const detail = await Promise.all([render(1, level, 0, 1), render(1, level, 1, 1)]);
      const detailMs = Math.round(performance.now() - detailStarted);
      const simple = await Promise.all([render(2, level, 0, 1), render(2, level, 1, 1)]);
      const strokes = outline.getContext('2d').getImageData(15, 12, 150, 70).data;
      const compare = canvases => [sample(canvases[0], 470, 300), sample(canvases[1], 20, 300), sample(canvases[0], 80, 380)];
      const thumb = document.getElementById('thumb');
      const signal = new AbortController().signal;
      await renderer.preview(id, 1, 160, thumb, signal);
      const response = await fetch('/api/revisions/fixture/original', { headers: { Range: `bytes=0-${bytes - 1}` } });
      const file = new File([await response.blob()], 'synthetic.pdf');
      await renderer.manifest('local-file', stored, file);
      const local = document.createElement('canvas');
      await renderer.tile('local-file', 1, level, 1, 1, local, signal);
      return { firstVisibleMs, detailMs, geometry: [spec.width, spec.height],
        dimensions: detail.map(canvas => [canvas.width, canvas.height]),
        overview: sample(outline, 120, 195), strokesVisible: strokes.some((red, i) => i % 4 === 0 && red > 0),
        detail: compare(detail), ordinary: compare(simple),
        thumbnail: [thumb.naturalWidth, thumb.naturalHeight], local: sample(local, 20, 300) };
    }, { bytes: pdf.length, candidate: variant > 0 });
    if (variant === 0) {
      // Bundles before PDFium stop at the PDF.js limit; later baselines render.
      if (result.error) {
        assert.match(result.error, /drawing complexity limit/);
        assert.equal(workers.filter(path => path.includes('/pdfium/')).length, 0);
      }
    } else {
      assert.equal(result.error, undefined, result.error);
      assert.deepEqual(result.geometry, [800, 1200]);
      assert.deepEqual(result.dimensions, [[512, 512], [288, 512]]);
      assert.deepEqual(result.overview, [255, 0, 0, 255]);
      assert.equal(result.strokesVisible, true);
      assert.deepEqual(result.detail, [[255, 0, 0, 255], [255, 0, 0, 255], [0, 0, 255, 255]]);
      assert.deepEqual(result.detail, result.ordinary);
      assert.deepEqual(result.thumbnail, [107, 160]);
      assert.deepEqual(result.local, result.detail[1]);
      assert.equal(workers.filter(path => path.includes('/pdfium/')).length, 2);
    }
    console.log(JSON.stringify({ variant: variant === 0 ? 'baseline' : 'candidate', ...result }));
    await context.close();
  }
} finally {
  await browser?.close();
  server.close();
}
