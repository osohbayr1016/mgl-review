import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { deflateSync } from 'node:zlib';
import { chromium } from 'playwright';

const baseline = process.env.MGL_PDF_RENDER_BASELINE === '1';
const assets = new URL(baseline ? '.wrangler/pdf-render-baseline/dist/' : 'dist/', import.meta.url);
const guardBytes = 96 * 1024 ** 2;
const width = 7200;
const height = 5400;

function fixture() {
  const sample = Buffer.alloc(width * height, 28);
  sample.fill(215, 0, width * height / 2);
  const image = deflateSync(sample);
  const stream = data => Buffer.from(`<< /Length ${data.length} >>\nstream\n${data}\nendstream`);
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 3 /Kids [3 0 R 6 0 R 9 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 720 540] /Resources << /XObject << /Scan 5 0 R >> >> /Contents 4 0 R >>',
    stream('q 720 0 0 540 0 0 cm /Scan Do Q\n1 0 0 rg 42 42 50 50 re f'),
    Buffer.concat([
      Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ${image.length} >>\nstream\n`),
      image, Buffer.from('\nendstream')
    ]),
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 720 540] /Resources << /XObject << /Scan 8 0 R >> >> /Contents 7 0 R >>',
    stream('q 720 0 0 540 0 0 cm /Scan Do Q'),
    '<< /Type /XObject /Subtype /Image /Width 50000 /Height 50000 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length 1 >>\nstream\nx\nendstream',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 720 540] /Contents 10 0 R >>',
    stream('0 0 1 rg 0 0 720 540 re f')
  ];
  const chunks = [Buffer.from('%PDF-1.4\n')];
  let offset = chunks[0].length;
  const offsets = ['0000000000 65535 f \n'];
  for (const [index, object] of objects.entries()) {
    offsets.push(`${String(offset).padStart(10, '0')} 00000 n \n`);
    const entry = Buffer.concat([Buffer.from(`${index + 1} 0 obj\n`), Buffer.from(object), Buffer.from('\nendobj\n')]);
    chunks.push(entry);
    offset += entry.length;
  }
  chunks.push(Buffer.from(`xref\n0 ${offsets.length}\n${offsets.join('')}trailer\n<< /Root 1 0 R /Size ${offsets.length} >>\nstartxref\n${offset}\n%%EOF\n`));
  return Buffer.concat(chunks);
}

const pdf = fixture();
const workerProbe = `
const ReviewTestCanvas = globalThis.OffscreenCanvas;
globalThis.OffscreenCanvas = class extends ReviewTestCanvas {
  constructor(width, height) {
    const bytes = width * height * 4;
    if (bytes >= 1024 ** 2) self.postMessage({ reviewTestCanvasBytes: bytes });
    if (bytes > ${guardBytes}) throw Error("Test prevented a large canvas allocation");
    super(width, height);
  }
};
`;
const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path === '/') return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><title>PDF render smoke</title>');
    if (path === '/fixture.pdf') return res.writeHead(200, { 'Content-Type': 'application/pdf' }).end(pdf);
    if (!/^\/static\/[a-z0-9_./-]+$/i.test(path) || path.includes('..')) return res.writeHead(404).end();
    const bytes = await readFile(new URL('.' + path, assets));
    const type = path.endsWith('.mjs') ? 'text/javascript' : 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
    if (path.endsWith('/pdf.worker.min.mjs')) res.write(workerProbe);
    res.end(bytes);
  } catch { res.writeHead(404).end(); }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined) });

async function sampleRendererMemory() {
  if (process.platform !== 'win32') return async () => undefined;
  const cdp = await browser.newBrowserCDPSession();
  const { processInfo } = await cdp.send('SystemInfo.getProcessInfo');
  await cdp.detach();
  const pids = processInfo.filter(proc => proc.type === 'renderer' && Number.isInteger(proc.id) && proc.id > 0).map(proc => proc.id);
  if (!pids.length) return async () => undefined;
  const powershell = spawn('powershell.exe', ['-NoProfile', '-Command',
    `for($i=0;$i -lt 110;$i++){ (Get-Process -Id ${pids.join(',')} -ErrorAction SilentlyContinue | Measure-Object WorkingSet64 -Sum).Sum; Start-Sleep -Milliseconds 25 }`],
  { windowsHide: true });
  let samples = '';
  powershell.stdout.on('data', chunk => { samples += chunk.toString(); });
  const finished = once(powershell, 'close');
  await Promise.race([once(powershell.stdout, 'data'), finished]);
  return async () => {
    await finished;
    return Math.max(0, ...samples.trim().split(/\s+/).map(Number));
  };
}

try {
  const page = await browser.newPage();
  await page.addInitScript(() => {
    window.largestPDFCanvasRequest = 0;
    window.Worker = class extends Worker {
      constructor(...args) {
        super(...args);
        this.addEventListener('message', ({ data }) => {
          if (data?.reviewTestCanvasBytes) {
            window.largestPDFCanvasRequest = Math.max(window.largestPDFCanvasRequest, data.reviewTestCanvasBytes);
          }
        });
      }
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.evaluate(async () => {
    const blob = await (await fetch('/fixture.pdf')).blob();
    window.file = new File([blob], 'scan.pdf');
    window.renderer = await import('/static/browser-pdf.mjs');
  });
  const peak = await sampleRendererMemory();
  const metrics = await page.evaluate(async () => {
    const file = window.file, renderer = window.renderer;
    const start = performance.now();
    const pages = await renderer.inspect(file);
    const id = 'synthetic';
    await renderer.manifest(id, { bytes: file.size, total_pages: pages }, file);
    async function tile(number, levelID) {
      const canvas = document.createElement('canvas');
      const sheet = await renderer.sheet(id, number);
      const level = sheet.levels[levelID];
      await renderer.tile(id, number, level, 0, 0, canvas, new AbortController().signal);
      const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      const sample = (x, y) => Array.from(pixels.slice((y * canvas.width + x) * 4, (y * canvas.width + x) * 4 + 4));
      const result = { first: sample(20, 20), red: pixels.some((red, i) => i % 4 === 0 && red === 255 && pixels[i + 1] === 0) };
      canvas.width = canvas.height = 0;
      return result;
    }
    let scan, scanError;
    try { scan = await tile(1, 1); }
    catch (error) { scanError = error.message; }
    const firstVisibleMs = Math.round(performance.now() - start);
    const zoom = scan && await tile(1, 3);
    window.smokeTile = tile;
    return { firstVisibleMs, scan, scanError, zoom,
      largestCanvasRequestBytes: window.largestPDFCanvasRequest };
  });
  const peakRendererWorkingSetBytes = await peak();
  if (baseline) {
    assert(metrics.largestCanvasRequestBytes > guardBytes, 'The guarded baseline should request an oversized canvas');
  } else {
    const { oversized, recovery } = await page.evaluate(async () => {
      let oversized;
      try { await window.smokeTile(2, 1); }
      catch (error) { oversized = { name: error.name, message: error.message }; }
      return { oversized, recovery: await window.smokeTile(3, 1) };
    });
    assert(metrics.largestCanvasRequestBytes <= 64 * 1024 ** 2);
    assert.deepEqual(metrics.scan, { first: [215, 215, 215, 255], red: true });
    assert.deepEqual(metrics.zoom.first, [215, 215, 215, 255]);
    assert.equal(oversized?.name, 'PDFRenderLimit');
    assert.match(oversized.message, /Download the original PDF/);
    assert.deepEqual(recovery.first, [0, 0, 255, 255]);
    metrics.oversized = oversized;
    metrics.recovery = recovery;
  }
  console.log(JSON.stringify({ ...metrics, peakRendererWorkingSetBytes, canvasGuardBytes: guardBytes }));
} finally {
  await browser.close();
  server.close();
}
