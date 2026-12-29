// A/B benchmark: zoomed sheet-by-sheet navigation in Edge for two Pages builds.
// Both builds start from identical prepared sheets. Reads of the original PDF
// get simulated network latency. Usage:
//   node zoom-scroll-bench.mjs BASELINE_DIST CANDIDATE_DIST [sheets=12] [lines=30000] [latencyMs=40]
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { extname, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { deflateSync } from 'node:zlib';
import { chromium } from 'playwright';
import { PDFDocument } from 'pdf-lib';
import { digest } from './http.mjs';

const [baseline, candidate] = process.argv.slice(2, 4).map(path => resolve(path));
assert(baseline && candidate, 'Pass baseline and candidate dist directories');
const [sheets, lines, latency] = [process.argv[4] ?? 12, process.argv[5] ?? 30000, process.argv[6] ?? 40].map(Number);
const doc = 'a'.repeat(32), revision = 'b'.repeat(32), original = `revisions/${revision}/original.pdf`;
const [width, height] = [2384, 1684], scale = 2047.999999 / width;

const pdf = await PDFDocument.create();
for (let sheet = 0; sheet < sheets; sheet++) {
  const page = pdf.addPage([width, height]);
  for (let i = 0; i < lines; i++) {
    const x = (i * 7919 + sheet * 31) % 2300 + 40, y = (i * 104729) % 1600 + 40;
    page.drawLine({ start: { x, y }, end: { x: x + (i % 23) * 3, y: y + (i % 17) * 2 }, thickness: 0.25 });
  }
}
const source = Buffer.from(await pdf.save());

function png(w, h) {
  const crc = buffer => {
    let c = ~0;
    for (const byte of buffer) { c ^= byte; for (let k = 0; k < 8; k++) c = c >>> 1 ^ (0xedb88320 & -(c & 1)); }
    return ~c >>> 0;
  };
  const chunk = (type, data) => {
    const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body));
    return Buffer.concat([length, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(w, 0); header.writeUInt32BE(h, 4); header[8] = 8; header[9] = 2;
  const rows = Buffer.alloc((w * 3 + 1) * h, 0xf4);
  for (let y = 0; y < h; y++) rows[y * (w * 3 + 1)] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
const fit = png(Math.ceil(width * scale), Math.ceil(height * scale)), thumb = png(192, 136);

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
  sqlite.exec(`INSERT INTO accounts VALUES('owner','Owner','reviewer','owner',9999999999);
    INSERT INTO documents VALUES('${doc}','Benchmark drawing','owner');
    INSERT INTO members VALUES('${doc}','owner');
    INSERT INTO assets VALUES('${original}','owner',${source.length},1,'2026-12-21');
    INSERT INTO revisions VALUES('${revision}','${doc}','owner','${original}','hash',${sheets},'2026-12-21');
    UPDATE review_preview_jobs SET state='ready';`);
  const insert = sqlite.prepare('INSERT INTO review_prepared_pages(revision,page,width,height,scale,sheet_number,sheet_title) VALUES(?,?,?,?,?,?,?)');
  for (let page = 1; page <= sheets; page++) insert.run(revision, page, width, height, scale, '', '');
  sqlite.prepare('INSERT INTO sessions VALUES(?,?,9999999999,0)').run(await digest(token), 'owner');
  const db = { prepare(sql) {
    const statement = sqlite.prepare(sql);
    const bound = (...values) => ({ bind: bound, run: async () => ({ meta: statement.run(...values) }),
      first: async column => { const row = statement.get(...values); return (column ? row?.[column] : row) ?? null; },
      all: async () => ({ success: true, results: statement.all(...values) }),
      execute: () => ({ success: true, results: statement.all(...values) }) });
    return bound();
  }, batch: async queries => queries.map(q => q.execute()) };
  const stats = { originalRequests: 0, originalBytes: 0 };
  const env = { PRODUCTION_HOST: 'mgl-review.pages.dev', DB: { withSession: () => db }, FILES: {
    async get(key, { range } = {}) {
      if (key === original) {
        stats.originalRequests++;
        stats.originalBytes += range ? range.length : source.length;
        await new Promise(done => setTimeout(done, latency));
        const body = range ? source.subarray(range.offset, range.offset + range.length) : source;
        return { body, size: source.length, httpEtag: '"pdf"' };
      }
      const body = key.endsWith('fit.png') ? fit : key.endsWith('thumb.png') ? thumb : null;
      return body && { body, size: body.length, httpEtag: '"png"' };
    },
    async head(key) { return this.get(key); }, async put() {}, async list() { return { objects: [] }; }
  } };
  return { worker, env, token, stats };
}

async function run(root, browser) {
  const { worker, env, token, stats } = await environment(root);
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, serviceWorkers: 'block' });
  await context.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), p = url.pathname;
    if (url.origin !== 'https://mgl-review.pages.dev') return route.abort();
    if (p.startsWith('/api/')) {
      const response = await worker.fetch(new Request(url, { method: req.method(),
        headers: { ...req.headers(), cookie: '__Host-mgl_review=' + token },
        body: ['GET', 'HEAD'].includes(req.method()) ? undefined : req.postDataBuffer() }), env, { waitUntil() {} });
      return route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()) });
    }
    const file = resolve(root, p.startsWith('/projects/') ? 'index.html' : '.' + p);
    if (!file.startsWith(root + sep)) return route.abort();
    const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.json': 'application/json' };
    const data = await readFile(file).catch(() => null);
    return data ? route.fulfill({ contentType: types[extname(file)] ?? 'application/octet-stream', body: data }) : route.fulfill({ status: 404 });
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(120000);
  await tab.routeWebSocket('**/*', ws => ws.close());
  const pass = async () => {
    await tab.goto(`https://mgl-review.pages.dev/projects/${doc}`);
    await tab.locator('#stage .prepared-sheet').first().waitFor({ state: 'visible' });
    const started = performance.now(), perSheet = [];
    for (let i = 0; i < 4; i++) await tab.keyboard.press('+');
    for (let number = 1; number <= sheets; number++) {
      const sheetStart = performance.now();
      if (number > 1) await tab.locator(`#pageList [data-page="${number}"]`).click();
      await tab.waitForFunction(n => document.querySelector(`#stage[data-sheet="${n}"] canvas[data-painted]`) ||
        document.querySelector(`.sheet-stage[data-sheet="${n}"] canvas[data-painted]`), number);
      perSheet.push(performance.now() - sheetStart);
    }
    return { totalMs: Math.round(performance.now() - started), medianSheetMs: Math.round(perSheet.sort((a, b) => a - b)[perSheet.length >> 1]),
      requests: stats.originalRequests, mib: +(stats.originalBytes / 1024 ** 2).toFixed(1) };
  };
  const cold = await pass();
  stats.originalRequests = stats.originalBytes = 0;
  // Let a background copy finish before the warm visit, as a real member's would.
  await tab.waitForTimeout(1500);
  const warm = await pass();
  await context.close();
  return { cold, warm };
}

const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined) });
try {
  console.log(JSON.stringify({ sheets, lines, latencyMs: latency, pdfMiB: +(source.length / 1024 ** 2).toFixed(1) }));
  for (const [name, root] of [['baseline', baseline], ['candidate', candidate]]) {
    console.log(JSON.stringify({ variant: name, ...await run(root, browser) }));
  }
} finally { await browser.close(); }
