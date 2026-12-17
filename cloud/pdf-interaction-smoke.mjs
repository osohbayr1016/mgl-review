import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { deflateSync } from 'node:zlib';
import { chromium } from 'playwright';

const variants = process.argv.slice(2).map(path => resolve(path));
assert.equal(variants.length, 2, 'Pass the previous and new Pages dist directories');
const sheetCount = 200;
const wide = process.env.MGL_PDF_WIDE_FIXTURE === '1';
const crop = wide ? '12 20 980 1360' : '12 20 780 1060';
const pageSize = wide ? '0 0 1340 968' : '0 0 1040 768';

function fixture() {
  const commands = ['0.12 0.25 0.65 rg 0 0 1000 1400 re f', '1 1 1 RG 0.3 w'];
  for (let index = 0; index < 18000; index++) {
    const x = index * 137 % 940, y = index * 197 % 1330;
    commands.push(`${x} ${y} m ${x + 60} ${y + 66} l S`);
  }
  const compressed = deflateSync(Buffer.from(commands.join('\n')));
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${sheetCount} /Kids [${Array.from({ length: sheetCount }, (_, index) => `${index + 4} 0 R`).join(' ')}] >>`,
    Buffer.concat([Buffer.from(`<< /Length ${compressed.length} /Filter /FlateDecode >>\nstream\n`), compressed, Buffer.from('\nendstream')])];
  for (let index = 0; index < sheetCount; index++) {
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 1000 1400] /CropBox [${crop}] /Rotate 90 /Contents 3 0 R >>`);
  }
  const parts = [Buffer.from('%PDF-1.4\n')];
  const offsets = ['0000000000 65535 f \n'];
  let length = parts[0].length;
  for (const [index, object] of objects.entries()) {
    const data = Buffer.concat([Buffer.from(`${index + 1} 0 obj\n`), Buffer.from(object), Buffer.from('\nendobj\n')]);
    offsets.push(`${String(length).padStart(10, '0')} 00000 n \n`);
    parts.push(data);
    length += data.length;
  }
  parts.push(Buffer.from(`xref\n0 ${offsets.length}\n${offsets.join('')}trailer\n<< /Root 1 0 R /Size ${offsets.length} >>\nstartxref\n${length}\n%%EOF\n`));
  return Buffer.concat(parts);
}

const pdf = fixture();
const documentId = 'd'.repeat(32), drawingPath = '/projects/' + documentId, revision = 'revision', actor = 'reviewer';
const manifest = { total_pages: sheetCount, bytes: pdf.length };
const workspace = { revision, manifest, members: [actor], revisions: [{ id: revision }], seq: 0, issues: [] };
const bootstrap = { me: { id: actor, name: 'Synthetic Reviewer', role: 'reviewer' }, employees: [],
  documents: [{ id: documentId, title: 'Synthetic 200-sheet drawing', owner: actor }], documentId, workspace };
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm' };

const server = createServer(async (request, response) => {
  const pathname = new URL(request.url, 'http://localhost').pathname;
  function json(data) { response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(data)); }
  if (pathname.endsWith('/original')) {
    const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range);
    if (!range) return response.writeHead(416).end();
    const start = Number(range[1]), end = Number(range[2]);
    if (request.headers['x-review-test-opening']) await delay(70);
    response.writeHead(206, { 'Content-Type': 'application/pdf', 'Content-Range': `bytes ${start}-${end}/${pdf.length}` })
      .end(pdf.subarray(start, end + 1));
    return;
  }
  if (pathname === '/api/bootstrap') return json(bootstrap);
  if (pathname.endsWith('/workspace')) return json(workspace);
  if (pathname.endsWith('/changes')) return json({ events: [], to: 0 });
  if (pathname.startsWith('/api/')) return json([]);
  const root = variants[Number(request.headers['x-review-test-variant'] ?? 0)];
  const name = resolve(root, pathname === drawingPath ? 'index.html' : pathname.slice(1));
  if (!name.startsWith(root + sep)) return response.writeHead(404).end();
  try {
    let body = await readFile(name);
    if (pathname === '/static/browser-pdf.mjs') {
      const render = 'async function render(pdf, number, canvas, scale, signal, clip, retain = false) {';
      body = body.toString().replace(render, render +
        '\n  window.testRasterStarts++; window.testDraws?.push({ number, scale, clip });');
    }
    response.writeHead(200, { 'Content-Type': types[extname(name)] ?? 'application/octet-stream' }).end(body);
  } catch { response.writeHead(404).end(); }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');

let browser;
try {
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined) });
  const repetitions = Number(process.env.MGL_INTERACTION_REPEATS ?? 3);
  const baseURL = `http://127.0.0.1:${server.address().port}`;
  for (let run = 0; run < repetitions; run++) {
    for (const deviceScaleFactor of [1, 2]) {
      const order = run % 2 === 0 ? [0, 1] : [1, 0];
      for (const index of order) {
        const variant = variants[index];
        const context = await browser.newContext({ extraHTTPHeaders: {
          'X-Review-Test-Variant': String(index), 'X-Review-Test-Opening': '1' },
          viewport: { width: 1440, height: 900 }, deviceScaleFactor });
        try {
          const page = await context.newPage();
          await page.addInitScript(() => {
            window.testDraws = [];
            window.testRasterStarts = 0;
            const started = performance.now();
            function sample() {
              const tiles = [...document.querySelectorAll('#stage canvas')];
              const details = tiles.filter(tile => Number(tile.style.zIndex) > 0);
              const visible = tile => tile.style.visibility === 'visible';
              const now = performance.now() - started;
              if (tiles.some(visible)) window.testFirstVisible ??= now;
              if (details.some(visible) && !details.every(visible)) window.testPartial = true;
              if (details.length && details.every(visible)) {
                window.testOpening = {
                  firstVisibleMs: Math.round(window.testFirstVisible), sharpMs: Math.round(now),
                  partiallySharp: Boolean(window.testPartial), draws: window.testDraws.filter(job => job.number === 1)
                };
                return;
              }
              requestAnimationFrame(sample);
            }
            requestAnimationFrame(sample);
          });
          await page.goto(baseURL + drawingPath);
          await page.waitForFunction(() => window.testOpening, null, { timeout: 20000 });
          const opening = await page.evaluate(() => window.testOpening);
          assert.equal(await page.locator('#overlay').getAttribute('viewBox'), pageSize);
          if (index === 1) {
            assert.equal(opening.partiallySharp, false, 'A cold viewport must reveal its sharp tiles together');
            if (deviceScaleFactor === 1) assert.equal(opening.draws.length, 1, 'Fit view must paint in one pass');
            else if (wide) assert.equal(opening.draws.at(-1).scale, Math.SQRT2, 'Use the intermediate detail that fits at 2×');
            else if (opening.draws.length > 1) assert.equal(opening.draws[0].scale, 0.25, 'A large viewport must paint its overview first');
          }
          const detailBytes = await page.locator('#stage canvas[style]').evaluateAll(tiles => tiles
            .filter(tile => Number(tile.style.zIndex) > 0)
            .reduce((total, tile) => total + tile.width * tile.height * 4, 0));
          assert(detailBytes <= 16 * 1024 ** 2);
          await page.waitForFunction(() => document.querySelector('#pageList [data-page="1"] img')?.naturalWidth > 0);
          const thumbnailPasses = await page.evaluate(() => window.testDraws
            .filter(job => job.number === 1 && job.scale === null).length);
          if (index === 1) assert.equal(thumbnailPasses, 0, 'Reuse the first sheet pixels for its thumbnail');
          if (index === 1 && run === 0 && deviceScaleFactor === 1 && process.env.MGL_VIEWER_SCREENSHOT) {
            await page.screenshot({ path: process.env.MGL_VIEWER_SCREENSHOT });
          }
          console.log(JSON.stringify({ variant, run: run + 1, deviceScaleFactor, ...opening,
            draws: opening.draws.map(job => job.scale), detailBytes, thumbnailPasses }));
        } finally { await context.close(); }
      }
    }
  }
  for (let run = 0; run < repetitions; run++) {
    for (const [index, variant] of variants.entries()) {
      const context = await browser.newContext({ extraHTTPHeaders: { 'X-Review-Test-Variant': String(index) },
        viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
      try {
        const page = await context.newPage();
        await page.addInitScript(() => { window.testRasterStarts = 0; });
        await page.goto(baseURL + drawingPath);
        const sharp = () => page.waitForFunction(() => {
          const tiles = [...document.querySelectorAll('#stage canvas')].filter(tile => Number(tile.style.zIndex) > 0);
          return tiles.length > 0 && tiles.every(tile => tile.style.visibility === 'visible');
        }, null, { timeout: 20000 });
        await sharp();
        const measurements = await page.evaluate(async () => {
          const view = document.getElementById('viewport'), bounds = view.getBoundingClientRect();
          const durations = [], frames = [];
          let moving = true, last;
          function sample(time) {
            if (last !== undefined) frames.push(time - last);
            last = time;
            if (moving) requestAnimationFrame(sample);
          }
          await new Promise(resolve => requestAnimationFrame(time => { sample(time); resolve(); }));
          const starts = window.testRasterStarts;
          for (let step = 0; step < 44; step++) {
            const time = performance.now();
            view.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, cancelable: true,
              clientX: bounds.left + bounds.width / 2, clientY: bounds.top + bounds.height / 2, deltaY: step % 11 < 6 ? -20 : 20 }));
            durations.push(performance.now() - time);
            await new Promise(resolve => setTimeout(resolve, 5));
          }
          await new Promise(resolve => requestAnimationFrame(resolve));
          moving = false;
          const p95 = values => values.toSorted((a, b) => a - b)[Math.ceil(values.length * .95) - 1] ?? 0;
          return { handlerP95Ms: p95(durations), frameP95Ms: p95(frames),
            framesOver33Ms: frames.filter(time => time > 33.4).length, rasterStartsDuringGesture: window.testRasterStarts - starts };
        });
        await page.waitForTimeout(140);
        await sharp();
        const after = await page.locator('#stage canvas').evaluateAll(tiles => tiles
          .filter(tile => Number(tile.style.zIndex) > 0).reduce((sum, tile) => sum + tile.width * tile.height * 4, 0));
        if (index === 1) assert(after <= 16 * 1024 ** 2, 'The sharp viewport must fit the canvas backing-store budget');
        assert.equal(await page.locator('#overlay').getAttribute('viewBox'), pageSize);
        console.log(JSON.stringify({ variant, run: run + 1, ...measurements, viewportDetailBytes: after }));
      } finally { await context.close(); }
    }
  }
} finally {
  await browser?.close();
  server.close();
}
