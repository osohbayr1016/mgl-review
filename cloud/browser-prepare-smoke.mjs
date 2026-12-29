// End-to-end check of free, browser-side PDF preparation in Edge:
//  1. A member opens a new revision that has no prepared sheets.
//  2. Their browser renders every sheet overview, thumbnail and title-block
//     label and publishes them through the authorized Pages Worker.
//  3. The drawing opens, zooms to sharp detail tiles and keeps a local copy.
//  4. A reload renders from the local copy without reading the original again.
// Usage: npm run build && node browser-prepare-smoke.mjs [dist]
// Benchmark: MGL_PREPARE_BENCH=20,30000 adds 20 A1 sheets with 30,000 lines each.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { extname, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { PDFDocument, rgb } from 'pdf-lib';
import { digest } from './http.mjs';

const root = resolve(process.argv[2] || 'dist');
const worker = (await import(pathToFileURL(resolve(root, '_worker.js')))).default;
const doc = 'a'.repeat(32), revision = 'b'.repeat(32), original = `revisions/${revision}/original.pdf`;

// Three dense vector sheets with Revit-like title blocks.
const pdf = await PDFDocument.create();
for (const [code, title] of [['A-101', 'Ground Floor Plan'], ['A-102', 'Roof Plan'], ['', '']]) {
  const page = pdf.addPage([1000, 700]);
  for (let i = 0; i < 400; i++) {
    page.drawLine({ start: { x: 20 + (i * 37) % 940, y: 120 + (i * 53) % 560 },
      end: { x: 40 + (i * 71) % 940, y: 130 + (i * 29) % 550 }, thickness: 0.4, color: rgb(0, 0, (i % 7) / 7) });
  }
  page.drawText('S-999', { x: 410, y: 300, size: 28 });
  if (!code) continue;
  page.drawText(title, { x: 806, y: 74, size: 15 });
  page.drawText(code, { x: 825, y: 26, size: 22 });
}
const [benchSheets = 0, benchLines = 0] = (process.env.MGL_PREPARE_BENCH ?? '').split(',').map(Number).filter(Number.isFinite);
for (let sheet = 0; sheet < benchSheets; sheet++) {
  const page = pdf.addPage([2384, 1684]);
  for (let i = 0; i < benchLines; i++) {
    const x = (i * 7919 + sheet * 31) % 2300 + 40, y = (i * 104729) % 1600 + 40;
    page.drawLine({ start: { x, y }, end: { x: x + (i % 23) * 3, y: y + (i % 17) * 2 }, thickness: 0.25 });
  }
}
const source = Buffer.from(await pdf.save());
const totalSheets = pdf.getPageCount();

const sqlite = new DatabaseSync(':memory:');
const migrate = name => sqlite.exec(readFileSync(new URL(`./migrations/${name}.sql`, import.meta.url), 'utf8'));
for (const name of ['0001_review', '0002_erp_auth', '0003_pdf_uploads', '0004_erp_notices', '0005_native_raster_pages',
  '0006_prepared_pdf_pages', '0007_deleted_markups', '0008_review_folders', '0009_batch_document_uploads', '0010_review_layers',
  '0011_catalog_deletions', '0012_issue_revit', '0014_shared_markups', '0013_reactions', '0015_sheet_reviews', '0016_sheet_names',
  '0017_correction_numbers', '0018_comment_mentions', '0019_catalog_moves', '0020_folder_renames', '0021_comment_changes', '0022_document_renames']) migrate(name);
const token = crypto.randomUUID().replaceAll('-', '').repeat(2);
sqlite.exec(`INSERT INTO accounts VALUES('peer','Peer','employee','peer',9999999999);
  INSERT INTO accounts VALUES('owner','Owner','reviewer','owner',9999999999);
  INSERT INTO documents VALUES('${doc}','Browser prepared drawing','owner');
  INSERT INTO members VALUES('${doc}','owner'),('${doc}','peer');
  INSERT INTO assets VALUES('${original}','owner',${source.length},1,'2026-12-21');
  INSERT INTO revisions VALUES('${revision}','${doc}','owner','${original}','hash',${totalSheets},'2026-12-21');`);
sqlite.prepare('INSERT INTO sessions VALUES(?,?,9999999999,0)').run(await digest(token), 'peer');
const db = {
  prepare(sql) {
    const statement = sqlite.prepare(sql);
    const bound = (...values) => ({
      bind: bound, run: async () => ({ meta: statement.run(...values) }),
      first: async column => { const row = statement.get(...values); return (column ? row?.[column] : row) ?? null; },
      all: async () => ({ success: true, results: statement.all(...values) }),
      execute: () => ({ success: true, results: statement.all(...values) })
    });
    return bound();
  },
  batch: async queries => {
    sqlite.exec('BEGIN');
    try { const result = queries.map(q => q.execute()); sqlite.exec('COMMIT'); return result; }
    catch (error) { sqlite.exec('ROLLBACK'); throw error; }
  }
};
const files = new Map([[original, source]]);
const reads = { original: 0, bytes: 0, previews: 0, puts: 0 };
const object = (key, data) => ({ body: data, size: data.length, httpEtag: '"' + key.length + '"' });
const env = { PRODUCTION_HOST: 'mgl-review.pages.dev', DB: { withSession: () => db }, FILES: {
  async get(key, { range } = {}) {
    const data = files.get(key);
    if (!data) return null;
    if (key === original) { reads.original++; reads.bytes += range ? range.length : data.length; }
    else reads.previews++;
    return object(key, range ? data.subarray(range.offset, range.offset + range.length) : data);
  },
  async head(key) { return files.has(key) ? object(key, files.get(key)) : null; },
  async put(key, data) { reads.puts++; files.set(key, Buffer.from(data)); },
  async list() { return { objects: [] }; }
} };

const origin = 'https://mgl-review.pages.dev', errors = [];
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined) });
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  await context.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), p = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (p.startsWith('/api/') || p === '/healthz') {
      const headers = { ...req.headers(), cookie: '__Host-mgl_review=' + token };
      const body = ['GET', 'HEAD'].includes(req.method()) ? undefined : req.postDataBuffer();
      const response = await worker.fetch(new Request(url, { method: req.method(), headers, body }), env, { waitUntil() {} });
      return route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers),
        body: Buffer.from(await response.arrayBuffer()) });
    }
    const file = resolve(root, p.startsWith('/projects/') || p === '/' ? 'index.html' : '.' + p);
    if (!file.startsWith(root + sep)) return route.abort();
    const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
      '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.json': 'application/json', '.png': 'image/png' };
    const data = await readFile(file).catch(() => null);
    return data ? route.fulfill({ contentType: types[extname(file)] ?? 'application/octet-stream', body: data }) : route.fulfill({ status: 404 });
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(30000);
  tab.on('pageerror', error => errors.push(error.message));
  const workers = [];
  tab.on('worker', worker => workers.push(new URL(worker.url()).pathname));
  const logs = [];
  tab.on('console', message => logs.push(message.type() + ': ' + message.text()));
  tab.on('requestfailed', req => logs.push('failed: ' + req.url()));
  tab.on('response', res => { if (res.status() >= 400) logs.push(res.status() + ' ' + res.url()); });
  process.on('exit', code => {
    if (!code) return;
    console.error('Preparation message:', globalThis.lastMessage);
    console.error('Prepared rows:', sqlite.isOpen ? sqlite.prepare('SELECT COUNT(*) n FROM review_prepared_pages').get().n : '?', reads);
    console.error(logs.slice(-40).join('\n'), errors);
  });
  await tab.routeWebSocket('**/*', ws => ws.close());

  let started = performance.now();
  await tab.goto(`${origin}/projects/${doc}`);
  const watch = setInterval(() => tab.locator('#preparationMessage').textContent().then(text => { globalThis.lastMessage = text; }).catch(() => {}), 500);
  await tab.locator('#stage .prepared-sheet').first().waitFor({ state: 'visible' });
  const opened = performance.now() - started;
  clearInterval(watch);
  const pages = sqlite.prepare('SELECT page,width,height,scale,sheet_number,sheet_title FROM review_prepared_pages ORDER BY page').all();
  assert.equal(pages.length, totalSheets);
  assert.deepEqual(pages.slice(0, 3).map(row => [row.page, row.width, row.height, row.sheet_number, row.sheet_title]),
    [[1, 1000, 700, 'A-101', 'Ground Floor Plan'], [2, 1000, 700, 'A-102', 'Roof Plan'], [3, 1000, 700, '', '']]);
  assert(pages.every(row => Math.ceil(Math.max(row.width, row.height) * row.scale) === 2048));
  assert.equal(sqlite.prepare('SELECT state FROM review_preview_jobs').get().state, 'ready');
  assert.equal(reads.puts, 2 * totalSheets);
  // Edge publishes lossless WebP overviews.
  const previews = [...files.keys()].filter(key => key.includes('/prepared-v1/'));
  assert(previews.length === 2 * totalSheets && previews.every(key => key.endsWith('.webp')), previews.join());
  const previewKiB = previews.reduce((sum, key) => sum + files.get(key).length, 0) / 1024;
  assert.deepEqual(await tab.locator('#pageList .sheet-title').allTextContents(), ['Ground Floor Plan', 'Roof Plan']);
  console.log(`PASS browser prepared ${totalSheets} sheets (${(source.length / 1024 ** 2).toFixed(1)} MiB) with names and opened the drawing in ${opened.toFixed(0)} ms` +
    ` (${(opened / totalSheets).toFixed(0)} ms per sheet, ${workers.filter(path => path.includes('/pdfium/')).length} PDFium workers,` +
    ` ${(previewKiB / totalSheets).toFixed(0)} KiB of WebP per sheet)`);

  // Zoom far in: detail tiles must render locally and become visible.
  await tab.locator('#viewport').click({ position: { x: 700, y: 450 } });
  started = performance.now();
  for (let i = 0; i < 8; i++) await tab.keyboard.press('+');
  await tab.locator('#stage canvas[data-painted]').first().waitFor({ state: 'attached' });
  console.log(`PASS sharp detail tiles after 8 zoom steps in ${(performance.now() - started).toFixed(0)} ms`);

  // The original is kept on this computer once the background copy finishes.
  await tab.waitForFunction(async () => (await (await caches.open('mgl-review-pdf-v1')).keys()).length === 1);
  const before = { ...reads };
  await tab.reload();
  started = performance.now();
  await tab.locator('#stage .prepared-sheet').first().waitFor({ state: 'visible' });
  for (let i = 0; i < 8; i++) await tab.keyboard.press('+');
  await tab.locator('#stage canvas[data-painted]').first().waitFor({ state: 'attached' });
  await tab.locator('#pageList [data-page="2"]').click();
  await tab.locator('#stage[data-sheet="2"]').waitFor();
  assert.equal(reads.original, before.original, 'Reopened drawing must render from the local copy');
  assert.equal(reads.puts, before.puts, 'Prepared sheets are not uploaded again');
  console.log(`PASS reopened, zoomed and changed sheet from the local copy in ${(performance.now() - started).toFixed(0)} ms ` +
    `with 0 original reads (first visit read ${(before.bytes / 1024).toFixed(0)} KiB)`);

  // Signing out removes the local drawings.
  await tab.evaluate(() => import('/static/pdf-cache.mjs').then(cache => cache.clearPDFCache()));
  assert.equal(await tab.evaluate(async () => (await caches.keys()).includes('mgl-review-pdf-v1')), false);
  assert.deepEqual(errors, []);
  console.log('PASS local drawing cache cleared');
} finally {
  await browser.close();
  sqlite.close();
}
