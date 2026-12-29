// A/B benchmark: time from pressing Upload until the new drawing is open, in Edge.
// The R2 stand-in models one shared uplink (bandwidth plus per-request latency).
// Usage: node upload-bench.mjs BASELINE_DIST CANDIDATE_DIST [sheets=20] [paddingMiB=36] [mbit=40]
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { extname, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { PDFDocument } from 'pdf-lib';
import { digest } from './http.mjs';

const [baseline, candidate] = process.argv.slice(2, 4).map(path => resolve(path));
assert(baseline && candidate, 'Pass baseline and candidate dist directories');
const [sheets, padding, mbit] = [process.argv[4] ?? 20, process.argv[5] ?? 36, process.argv[6] ?? 40].map(Number);
const latency = 60, bytesPerMs = mbit * 1e6 / 8 / 1000;

const pdf = await PDFDocument.create();
for (let sheet = 0; sheet < sheets; sheet++) {
  const page = pdf.addPage([2384, 1684]);
  for (let i = 0; i < 20000; i++) {
    const x = (i * 7919 + sheet * 31) % 2300 + 40, y = (i * 104729) % 1600 + 40;
    page.drawLine({ start: { x, y }, end: { x: x + (i % 23) * 3, y: y + (i % 17) * 2 }, thickness: 0.25 });
  }
}
// Embedded raster data in real drawings makes files large without more drawing work.
if (padding) pdf.context.register(pdf.context.stream(Buffer.alloc(padding * 1024 ** 2, 7)));
const source = Buffer.from(await pdf.save());

// Workers-only stream; the harness checks lengths through R2 sizes instead.
globalThis.FixedLengthStream ??= class extends TransformStream { constructor() { super(); } };

async function environment(root) {
  const worker = (await import(pathToFileURL(resolve(root, '_worker.js')) + '?' + root.length)).default;
  const sqlite = new DatabaseSync(':memory:');
  for (const name of ['0001_review', '0002_erp_auth', '0003_pdf_uploads', '0004_erp_notices', '0005_native_raster_pages',
    '0006_prepared_pdf_pages', '0007_deleted_markups', '0008_review_folders', '0009_batch_document_uploads', '0010_review_layers',
    '0011_catalog_deletions', '0012_issue_revit', '0014_shared_markups', '0013_reactions', '0015_sheet_reviews', '0016_sheet_names',
    '0017_correction_numbers', '0018_comment_mentions', '0019_catalog_moves', '0020_folder_renames', '0021_comment_changes', '0022_document_renames']) {
    sqlite.exec(readFileSync(new URL(`./migrations/${name}.sql`, import.meta.url), 'utf8'));
  }
  const token = crypto.randomUUID().replaceAll('-', '').repeat(2);
  sqlite.exec("INSERT INTO accounts VALUES('owner','Owner','reviewer','owner',9999999999)");
  sqlite.prepare('INSERT INTO sessions VALUES(?,?,9999999999,0)').run(await digest(token), 'owner');
  const db = { prepare(sql) {
    const statement = sqlite.prepare(sql);
    const bound = (...values) => ({ bind: bound, run: async () => ({ meta: statement.run(...values) }),
      first: async column => { const row = statement.get(...values); return (column ? row?.[column] : row) ?? null; },
      all: async () => ({ success: true, results: statement.all(...values) }),
      execute: () => ({ success: true, results: statement.all(...values) }) });
    return bound();
  }, batch: async queries => {
    sqlite.exec('BEGIN');
    try { const result = queries.map(q => q.execute()); sqlite.exec('COMMIT'); return result; }
    catch (error) { sqlite.exec('ROLLBACK'); throw error; }
  } };
  // One uplink: transfers queue behind each other; latency overlaps.
  let linkFree = 0;
  const transfer = async bytes => {
    await new Promise(done => setTimeout(done, latency));
    const start = Math.max(performance.now(), linkFree);
    linkFree = start + bytes / bytesPerMs;
    await new Promise(done => setTimeout(done, linkFree - performance.now()));
  };
  const objects = new Map(), parts = new Map();
  const object = (data, extra = {}) => ({ body: data, size: data.length, httpEtag: '"x"', etag: 'x', ...extra });
  const env = { PRODUCTION_HOST: 'mgl-review.pages.dev', DB: { withSession: () => db }, FILES: {
    async createMultipartUpload(key, options) { return { uploadId: 'u-' + key, key, options }; },
    resumeMultipartUpload(key) { return {
      async uploadPart(number, body) {
        const data = Buffer.from(await new Response(body).arrayBuffer());
        await transfer(data.length);
        parts.set(key + number, data);
        return { partNumber: number, etag: 'p' + number };
      },
      async complete(list) {
        const data = Buffer.concat(list.map(({ partNumber }) => parts.get(key + partNumber)));
        const upload = JSON.parse(sqlite.prepare('SELECT id FROM pdf_uploads WHERE asset=?').get(key) ? '1' : '0');
        objects.set(key, object(data, { customMetadata: { upload: sqlite.prepare('SELECT id FROM pdf_uploads WHERE asset=?').get(key)?.id }, etag: 'm' + upload }));
        return objects.get(key);
      },
      async abort() {}
    }; },
    async put(key, data) {
      const bytes = Buffer.from(data instanceof ReadableStream ? await new Response(data).arrayBuffer() : data);
      await transfer(bytes.length);
      objects.set(key, object(bytes));
      return object(bytes);
    },
    async get(key, { range } = {}) {
      const item = objects.get(key);
      if (!item) return null;
      return range ? object(item.body.subarray(range.offset, range.offset + range.length), { size: item.size }) : item;
    },
    async head(key) { return objects.get(key) ?? null; },
    async list() { return { objects: [] }; }
  } };
  return { worker, env, token };
}

async function run(root, browser) {
  const { worker, env, token } = await environment(root);
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, serviceWorkers: 'block' });
  await context.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), p = url.pathname;
    if (url.origin !== 'https://mgl-review.pages.dev') return route.abort();
    if (p.startsWith('/api/')) {
      const body = ['GET', 'HEAD'].includes(req.method()) ? undefined : req.postDataBuffer() ?? Buffer.alloc(0);
      // Intercepted requests omit Content-Length; the browser sends it on the wire.
      const length = body ? { 'content-length': String(body.length) } : {};
      const response = await worker.fetch(new Request(url, { method: req.method(),
        headers: { ...req.headers(), ...length, cookie: '__Host-mgl_review=' + token }, body }), env, { waitUntil() {} });
      return route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()) });
    }
    const file = resolve(root, p === '/' || p.startsWith('/projects/') ? 'index.html' : '.' + p);
    if (!file.startsWith(root + sep)) return route.abort();
    const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.json': 'application/json' };
    const data = await readFile(file).catch(() => null);
    return data ? route.fulfill({ contentType: types[extname(file)] ?? 'application/octet-stream', body: data }) : route.fulfill({ status: 404 });
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(Number(process.env.BENCH_TIMEOUT ?? 600000));
  const logs = [];
  tab.on('console', message => logs.push(message.type() + ': ' + message.text()));
  tab.on('pageerror', error => logs.push('pageerror: ' + error.message));
  tab.on('response', response => { if (response.status() >= 400) logs.push(response.status() + ' ' + response.url()); });
  try {
  await tab.routeWebSocket('**/*', ws => ws.close());
  await tab.goto('https://mgl-review.pages.dev/');
  await tab.click('#catalogUpload');
  await tab.setInputFiles('#batchFiles', { name: 'Bench.pdf', mimeType: 'application/pdf', buffer: source });
  const started = performance.now();
  await tab.click('#batchSubmit');
  await tab.locator('#batchClose:text-is("Done")').waitFor();
  const uploadDialogMs = performance.now() - started;
  await tab.click('#batchClose');
  await tab.locator('.catalog-link').first().click();
  await tab.locator('#stage .prepared-sheet').first().waitFor({ state: 'visible' });
  const openMs = performance.now() - started;
  await context.close();
  return { uploadDialogMs: Math.round(uploadDialogMs), untilDrawingOpenMs: Math.round(openMs) };
  } catch (error) {
    console.error('Dialog:', await tab.locator('#batchMessage').textContent().catch(() => '?'),
      '|', await tab.locator('#batchFileList').textContent().catch(() => '?'));
    console.error(logs.slice(-30).join('\n'));
    throw error;
  }
}

const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined) });
try {
  console.log(JSON.stringify({ sheets, pdfMiB: +(source.length / 1024 ** 2).toFixed(1), uplinkMbit: mbit, latencyMs: latency }));
  for (const [name, root] of [['baseline', baseline], ['candidate', candidate]]) {
    console.log(JSON.stringify({ variant: name, ...await run(root, browser) }));
  }
} finally { await browser.close(); }
