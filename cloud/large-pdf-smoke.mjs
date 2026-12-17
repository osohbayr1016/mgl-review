import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, createReadStream, mkdtempSync, openSync, writeSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { chromium } from 'playwright';

const baseURL = process.env.MGL_REVIEW_TEST_ORIGIN ?? 'http://127.0.0.1:18794';
const baseline = process.env.MGL_REVIEW_PDF_BASELINE === '1';
const uninterrupted = process.env.MGL_REVIEW_PDF_UNINTERRUPTED === '1';
const directory = fileURLToPath(new URL('.wrangler/large-pdf-case-', import.meta.url));
const fixture = join(mkdtempSync(directory), 'large-drawings.pdf');
const pageCount = 55;

function writeFixture() {
  const fd = openSync(fixture, 'wx');
  const offsets = [0];
  let position = 0;
  const write = data => { position += writeSync(fd, typeof data === 'string' ? Buffer.from(data) : data); };
  const object = (dictionary, stream) => {
    offsets.push(position);
    write(`${offsets.length - 1} 0 obj\n${dictionary}`);
    if (stream) { write('\nstream\n'); write(stream); write('\nendstream'); }
    write('\nendobj\n');
  };
  const image = Buffer.alloc(1200 * 1200 * 3);
  for (let offset = 0; offset < image.length; offset += 3) {
    image[offset] = 30;
    image[offset + 1] = (offset >> 10) & 127;
    image[offset + 2] = 210;
  }
  try {
    write('%PDF-1.4\n');
    object('<< /Type /Catalog /Pages 2 0 R >>');
    const pages = Array.from({ length: pageCount }, (_, index) => `${4 + index * 3} 0 R`).join(' ');
    object(`<< /Type /Pages /Count ${pageCount} /Kids [${pages}] >>`);
    object('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
    for (let index = 0; index < pageCount; index++) {
      const page = 4 + index * 3;
      const large = index >= 2;
      const crop = index === 0 ? '/CropBox [10 20 610 420] /Rotate 90' : '';
      const resources = large ? `/XObject << /Im0 ${page + 2} 0 R >>` : '';
      object(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 700 500] ${crop} /Resources << /Font << /F1 3 0 R >> ${resources} >> /Contents ${page + 1} 0 R >>`);
      const stream = Buffer.from(large ? 'q 360 0 0 350 70 50 cm /Im0 Do Q' : '0.05 0.2 0.8 rg 20 50 560 325 re f\n1 1 1 rg BT /F1 20 Tf 45 130 Td (MGL Large Synthetic Drawing) Tj ET\n');
      object(`<< /Length ${stream.length} >>`, stream);
      if (large) object(`<< /Type /XObject /Subtype /Image /Width 1200 /Height 1200 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${image.length} >>`, image);
      else object('null');
    }
    const xref = position;
    write(`xref\n0 ${offsets.length}\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  } finally { closeSync(fd); }
}

async function hash(stream) {
  const digest = createHash('sha256');
  for await (const chunk of stream) digest.update(chunk);
  return digest.digest('hex');
}

async function rendererWorkingSet(browser) {
  if (process.platform !== 'win32') return undefined;
  const devtools = await browser.newBrowserCDPSession();
  try {
    const { processInfo } = await devtools.send('SystemInfo.getProcessInfo');
    const pids = processInfo.filter(process => process.type === 'renderer' && Number.isInteger(process.id) && process.id > 0)
      .map(process => process.id);
    if (!pids.length) return undefined;
    const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-Command',
      `(Get-Process -Id ${pids.join(',')} -ErrorAction SilentlyContinue | Measure-Object -Property WorkingSet64 -Sum).Sum`]);
    return Number(stdout.trim());
  } finally { await devtools.detach(); }
}

writeFixture();
const { size } = await stat(fixture);
const { accounts } = JSON.parse(await readFile(new URL('.wrangler/accounts.local.json', import.meta.url), 'utf8'));
const reviewer = accounts.find(account => account.id === 'reviewer');
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined) });
try {
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  page.setDefaultTimeout(120000);
  page.on('pageerror', error => console.error(`Browser: ${error.message}`));
  await page.goto('/');
  await page.locator('#account').fill(reviewer.id);
  await page.locator('#token').fill(reviewer.token);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.locator('#app').waitFor();
  const title = `Large PDF smoke ${Date.now()}`;
  async function selectPDF() {
    await page.locator('#catalogUpload').click();
    await page.locator('#batchFiles').setInputFiles(fixture);
    await page.getByLabel('Drawing name').fill(title);
    await page.getByRole('dialog', { name:'Upload PDFs' }).getByRole('button', { name:'Upload PDFs' }).click();
  }

  const stored = new Set();
  let resumed = uninterrupted;
  let failedRequests = 0;
  const resumedParts = [];
  const partNumber = url => Number(url.split('/').at(-1));
  await page.route('**/api/pdf-uploads/*/parts/*', async route => {
    const part = partNumber(route.request().url());
    if (!resumed && part === 2) {
      if (++failedRequests === 4) resumed = true;
      await route.abort();
    } else {
      if (resumed) resumedParts.push(part);
      await route.continue();
    }
  });
  page.on('response', response => {
    if (!resumed && response.ok() && /\/parts\/\d+$/.test(response.url())) stored.add(partNumber(response.url()));
    if (response.status() >= 500) console.error(`HTTP ${response.status()} ${new URL(response.url()).pathname}`);
  });
  const originalRequests = [];
  page.on('request', request => {
    if (request.method() === 'GET' && request.url().endsWith('/original')) originalRequests.push(request);
  });
  const complete = page.waitForResponse(response => response.url().endsWith('/complete'));
  const start = performance.now();
  await selectPDF();
  const response = await complete;
  assert.equal(response.status(), 200, await response.text());
  const { document: drawing, revision, pages } = await response.json();
  assert.equal(pages, pageCount);
  assert(resumedParts.includes(2));
  if (!uninterrupted) assert(failedRequests === 4 && stored.size > 0, 'The queue keeps confirmed parts across automatic retries');
  assert(!resumedParts.some(part => stored.has(part)), 'Previously confirmed parts should not upload again');
  const finalized = performance.now();
  await page.getByRole('button', { name:'Done',exact:true }).click();
  await page.locator(`#catalogList a[href="/projects/${drawing}"]`).click();
  await page.waitForFunction(id => document.getElementById('original').getAttribute('href') === `/api/revisions/${id}/original`,
    revision, { timeout: 20000 });
  const canvasReady = dimensions => page.waitForFunction(expected => {
    if (document.querySelector('#overlay')?.getAttribute('viewBox') !== expected) return false;
    return [...document.querySelectorAll('#tiles canvas')].some(canvas => {
      if (canvas.style.visibility !== 'visible') return false;
      const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      return pixels.some((value, index) => index % 4 === 0 && value < 100);
    });
  }, dimensions, { timeout: 20000 });
  await canvasReady('0 0 400 600');
  const firstVisibleMs = Math.round(performance.now() - finalized);
  const bytesRequested = () => originalRequests.filter(request => request.url().includes(`/${revision}/`)).reduce((total, request) => {
    const { range } = request.headers();
    assert.match(range, /^bytes=\d+-\d+$/, 'Viewport should use byte ranges only');
    const [begin, end] = range.slice(6).split('-').map(Number);
    return total + end - begin + 1;
  }, 0);
  const firstBytes = bytesRequested();
  assert(firstBytes < 8 * 1024 ** 2, `First sheet requested ${firstBytes} bytes`);
  const rendererWorkingSetBytes = await rendererWorkingSet(browser);
  let reopenedBytes = firstBytes;
  if (!baseline) {
    originalRequests.length = 0;
    await page.reload();
    await page.locator('#documents').selectOption(drawing);
    await page.waitForFunction(id => document.getElementById('original').getAttribute('href') === `/api/revisions/${id}/original`, revision);
    await canvasReady('0 0 400 600');
    reopenedBytes = bytesRequested();
    assert(reopenedBytes > 0 && reopenedBytes < 8 * 1024 ** 2, 'Reload should use authorized byte ranges');
  }
  if (!await page.locator('#pages').isVisible()) await page.getByRole('button', { name: 'Sheets', exact: true }).click();
  await page.locator('#pageList [data-page="3"]').click();
  await canvasReady('0 0 700 500');
  const cookie = (await context.cookies(baseURL)).map(({ name, value }) => `${name}=${value}`).join('; ');
  const original = await fetch(`${baseURL}/api/revisions/${revision}/original`, { headers: { Cookie: cookie } });
  assert.equal(original.status, 200);
  assert.equal(Number(original.headers.get('content-length')), size);
  assert.equal(await hash(original.body), await hash(createReadStream(fixture)), 'The stored PDF must match all original bytes');
  console.log(JSON.stringify({ bytes: size, sheets: pages, confirmedPartsReused: stored.size, uploadMs: Math.round(finalized - start), firstVisibleMs, firstBytes, reopenedBytes, rendererWorkingSetBytes }));
} finally { await browser.close(); }
