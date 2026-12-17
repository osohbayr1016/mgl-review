import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { openAssigneePicker, pickAssignee } from './assignee-picker-test.mjs';
import { chromium } from 'playwright';
import { PDFDocument } from 'pdf-lib';
import { readPreparedPage } from './prepared-pages.mjs';

const [baseline, candidate] = process.argv.slice(2).map(path => resolve(path));
assert(baseline && candidate, 'Pass baseline and candidate Pages dist paths');
const root = new URL('../', import.meta.url);
const revision = 'c'.repeat(32), documentId = 'd'.repeat(32), actor = 'reviewer';
const drawingPath = '/projects/' + documentId;
const artwork = '0 0 1 rg 10 20 600 400 re f\n1 0 0 rg 310 240 200 80 re f\n';
const objects = [
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 750 520] /CropBox [10 20 610 420] /Rotate 90 /UserUnit 2 /Contents 5 0 R >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 420] /Contents 5 0 R >>',
  `<< /Length ${artwork.length} >>\nstream\n${artwork}endstream`
];
let source = '%PDF-1.7\n';
const offsets = objects.map((object, index) => {
  const offset = source.length;
  source += `${index + 1} 0 obj\n${object}\nendobj\n`;
  return offset;
});
source += `xref\n0 6\n0000000000 65535 f \n${offsets.map(n => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}` +
  `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${source.length}\n%%EOF\n`;
const pdf = Buffer.from(source);
// Locate an available loopback port for this test's child, without touching other servers.
const reservation = createServer().listen(0, '127.0.0.1');
await once(reservation, 'listening');
const port = reservation.address().port;
await new Promise(resolve => reservation.close(resolve));
const origin = `http://127.0.0.1:${port}`;
const native = spawn(process.env.MGL_RENDER_PYTHON || 'python', ['cloud/native-render/server.py'], {
  cwd: root, windowsHide: true, env: { ...process.env, RENDER_PORT: String(port), PYTHONPATH: fileURLToPath(root) },
  stdio: ['ignore', 'inherit', 'inherit']
});
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.svg': 'image/svg+xml' };
const prepared = [], requests = new Map(), assetRequests = new Map(), phases = new Map();
const earlier = 'e'.repeat(32);
let releaseFit, fitPause, retries = 0, manifestErrors = 1, fitErrors = 1;
const revisit = process.env.MGL_PREPARED_REVISIT;
const zoomRetry = process.env.MGL_ZOOM_RETRY;
const overview = process.env.MGL_OVERVIEW;
const adminAssignment = process.env.MGL_ADMIN_ASSIGNMENT;
const assigneeAdmin = { id: 'mgl:8', name: 'Eligible Admin', role: 'reviewer' };
const assigneeEmployee = { id: 'mgl:6', name: 'Eligible Engineer', role: 'employee' };
const outsideAdmin = { id: 'mgl:9', name: 'Outside Admin', role: 'reviewer' };
const project = 'mgl:42';
const revisitFitRequests = new Map();
let revisitHold = false, revisitFirstFailure = true;
let browser, server;
try {
  for (let attempt = 0; ; attempt++) {
    try { if ((await fetch(origin + '/health', { method: 'HEAD' })).headers.get('X-Review-Prepared') === '1') break; }
    catch { /* Wait for Python to start. */ }
    assert(attempt < 50 && native.exitCode === null, 'Preparation server did not start');
    await delay(100);
  }
  const start = performance.now();
  const stage = offset => fetch(`${origin}/source/${revision}?offset=${offset}&total=${pdf.length}`, {
    method: 'PUT', body: offset ? pdf.subarray(offset) : pdf.subarray(0, 256)
  });
  assert.equal((await stage(0)).status, 204);
  const partial = await fetch(`${origin}/source/${revision}`, { method: 'HEAD' });
  assert.equal(partial.status, 404);
  assert.equal(partial.headers.get('X-Source-Offset'), '256');
  assert.equal((await stage(256)).status, 204);
  for (const page of [1, 2]) {
    const response = await fetch(`${origin}/prepare/${revision}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pages: 2, page })
    });
    assert.equal(response.status, 200);
    prepared.push(await readPreparedPage(response));
  }
  assert.deepEqual(prepared.map(({ width, height }) => [width, height]), [[800, 1200], [600, 420]]);
  const reduced = await fetch(`${origin}/prepare/${revision}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pages: 2, page: 1, pageBudget: 320 * 1024, reduced: true })
  });
  assert.equal(reduced.status, 200);
  const fallback = await readPreparedPage(reduced);
  assert.deepEqual([fallback.width, fallback.height], [800, 1200]);
  assert(fallback.scale < prepared[0].scale && fallback.fit.length + fallback.thumb.length <= 320 * 1024);
  console.log(JSON.stringify({ prepareMs: Math.round(performance.now() - start), previewBytes: prepared.map(sheet => sheet.fit.length + sheet.thumb.length) }));
  server = createServer(async (request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    const tag = request.headers['x-prepared-smoke'];
    const isCandidate = tag?.startsWith('candidate');
    const isRevisit = tag?.endsWith('-revisit');
    const isAdminAssignment = tag === 'candidate-admin-assignment';
    const requestedRevision = pathname.split('/')[3];
    function manifestFor(id) {
      if (isRevisit || tag?.endsWith('-overview')) return { total_pages: 92, bytes: pdf.length, preparation_state: 'ready',
        prepared_pages: Array.from({ length: 92 }, (_, index) => {
          const { width, height, scale } = prepared[index % prepared.length];
          return [index + 1, width, height, scale];
        }) };
      const [state, count] = phases.get(tag + id) ?? ['ready', 2];
      return { total_pages: 2, bytes: pdf.length, preparation_state: state,
        native_pages: tag === 'candidate-zoom' ? [1] : [], prepared_pages: isCandidate ?
        prepared.slice(0, count).map(({ width, height, scale }, index) => [index + 1, width, height, scale]) : [] };
    }
    const workspace = { revision, manifest: manifestFor(revision), members: [actor],
      revisions: [{ id: revision }, { id: earlier }], issues: [], seq: 0 };
    const json = object => response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(object));
    if (pathname === '/api/bootstrap') {
      const me = { id: actor, name: 'Synthetic Reviewer', role: 'reviewer' };
      const drawing = { id: documentId, title: 'Prepared preview smoke', owner: actor };
      const employees = isAdminAssignment ? [me, assigneeAdmin, assigneeEmployee, outsideAdmin] : [];
      if (isAdminAssignment) {
        drawing.erp_project = project;
        me.projects = { [project]: [actor, assigneeAdmin.id, assigneeEmployee.id] };
      }
      return json({ me, employees, documents: [drawing], documentId, workspace });
    }
    if (isAdminAssignment && request.method === 'POST' && pathname === `/api/documents/${documentId}/issues`) {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks));
      return json({ ...body, id: 'c'.repeat(32), document_id: documentId, revision_id: revision,
        reviewer: actor, status: 'open', version: 0, comments: [], attachments: [], history: [] });
    }
    if (pathname.endsWith('/workspace')) return json(workspace);
    if (pathname.endsWith('/manifest')) {
      if (tag === 'candidate-failure' && manifestErrors-- > 0) return response.writeHead(503).end();
      return json(manifestFor(requestedRevision));
    }
    if (pathname.endsWith('/prepare') && request.method === 'POST') {
      retries++;
      if (tag === 'candidate-failure' && retries === 1) return response.writeHead(503).end();
      phases.set(tag + revision, ['queued', 1]);
      return json({ accepted: true });
    }
    if (pathname.endsWith('/changes')) return json({ events: [], to: 0 });
    if (pathname.endsWith('/original')) {
      requests.set(tag, (requests.get(tag) ?? 0) + 1);
      const [, first, last] = (request.headers.range ?? '').match(/^bytes=(\d+)-(\d+)$/)?.map(Number) ?? [];
      if (!Number.isFinite(last)) return response.writeHead(416).end();
      await delay(70);
      return response.writeHead(206, { 'Content-Range': `bytes ${first}-${last}/${pdf.length}` }).end(pdf.subarray(first, last + 1));
    }
    const asset = pathname.match(/\/prepared\/([1-9]\d*)\/(fit|thumb)\.png$/);
    if (asset) {
      assetRequests.set(tag, (assetRequests.get(tag) ?? 0) + 1);
      if (tag === 'candidate-gate' && fitPause) await fitPause;
      if (tag === 'candidate-failure' && asset[2] === 'fit' && fitErrors-- > 0) return response.writeHead(503).end();
      const number = Number(asset[1]);
      if (number > (isRevisit || tag?.endsWith('-overview') ? 92 : prepared.length)) return response.writeHead(404).end();
      if (isRevisit && asset[2] === 'fit') {
        revisitFitRequests.set(number, (revisitFitRequests.get(number) ?? 0) + 1);
        if (revisitHold) return response.writeHead(503).end();
        if (isCandidate && number === 2 && revisitFirstFailure) {
          revisitFirstFailure = false;
          return response.writeHead(503).end();
        }
      }
      return response.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'private, no-store' })
        .end(prepared[(number - 1) % prepared.length][asset[2]]);
    }
    if (pathname.startsWith('/api/')) return json([]);
    const folder = isCandidate && !(isAdminAssignment && adminAssignment === 'baseline') ? candidate : baseline;
    const file = resolve(folder, pathname === drawingPath ? 'index.html' : pathname.slice(1));
    if (!file.startsWith(folder + sep)) return response.writeHead(404).end();
    try {
      const body = await readFile(file);
      response.writeHead(200, { 'Content-Type': types[extname(file)] }).end(body);
    }
    catch { response.writeHead(404).end(); }
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined) });
  const site = `http://127.0.0.1:${server.address().port}${drawingPath}`;
  if (zoomRetry) await checkZoomRecovery(browser, site);
  if (overview==='measure') {
    for(const build of ['baseline','candidate']){
      const context=await browser.newContext({viewport:{width:1440,height:900},
        extraHTTPHeaders:{'X-Prepared-Smoke':build+'-overview'}});
      try {
        const page=await context.newPage();
        await page.goto(site);
        await page.locator('#stage .prepared-sheet').waitFor();
        await page.locator('#zoomLevel').click();
        await page.locator('#viewerValue').fill('5');
        await page.locator('#viewerValue').press('Enter');
        await page.waitForFunction(()=>document.querySelectorAll('.sheet-stage:not([aria-busy])').length>=12);
        await delay(500);
        const stats=await page.evaluate(()=>{
          const assets=performance.getEntriesByType('resource').filter(r=>r.name.includes('/prepared/'));
          return {fit:assets.filter(r=>r.name.endsWith('/fit.png')).length,
            thumbs:assets.filter(r=>r.name.endsWith('/thumb.png')).length,
            imageBytes:assets.reduce((sum,r)=>sum+r.encodedBodySize,0)};
        });
        console.log('5% overview',build,stats);
      } finally {await context.close();}
    }
  }else if (overview) {
    const context=await browser.newContext({viewport:{width:1440,height:900},
      extraHTTPHeaders:{'X-Prepared-Smoke':'candidate-overview'}});
    const page=await context.newPage();
    page.setDefaultTimeout(6000);
    const errors=[],hits=[];
    page.on('pageerror',error=>errors.push(error.message));
    const gates=[Promise.withResolvers(),Promise.withResolvers()];
    try {
      await page.route('**/prepared/*/*.png',async route=>{
        const path=new URL(route.request().url()).pathname.split('/prepared/')[1];
        hits.push(path);
        if(path==='8/thumb.png')await gates[0].promise;
        if(path==='9/thumb.png')await gates[1].promise;
        await route.continue();
      });
      await page.goto(site);
      await page.locator('#stage .prepared-sheet').waitFor();
      await page.locator('#zoomLevel').click();
      await page.locator('#viewerValue').fill('5');
      await page.locator('#viewerValue').press('Enter');
      const progress=page.locator('#sheetProgress');
      await progress.waitFor();
      await page.locator('[data-sheet="7"] canvas.prepared-sheet').waitFor();
      const waiting=page.locator('[data-sheet="8"][aria-busy="true"]');
      assert.equal(await waiting.evaluate(node=>getComputedStyle(node,'::after').content),'none');
      assert.equal(hits.filter(path=>path==='7/thumb.png').length,1);
      assert(!hits.includes('7/fit.png'));
      await page.waitForFunction(()=>Number(document.querySelector('#sheetProgress').getAttribute('aria-valuenow'))>0);
      const before=Number(await progress.getAttribute('aria-valuenow'));
      gates[0].resolve();
      await page.waitForFunction(n=>Number(document.querySelector('#sheetProgress').getAttribute('aria-valuenow'))>n,before);
      const after=Number(await progress.getAttribute('aria-valuenow'));
      assert(after<100);
      gates[1].resolve();
      await progress.waitFor({state:'hidden'});
      await page.locator('[data-sheet="9"] canvas.prepared-sheet').waitFor();
      console.log('PASS overview progress', {before,after,fit:hits.filter(p=>p.endsWith('fit.png')).length,
        thumb:hits.filter(p=>p.endsWith('thumb.png')).length});
      await page.locator('#singlePage').click();
      await page.locator('#pageNumber').click();
      await page.locator('#viewerValue').fill('8');
      await page.locator('#viewerValue').press('Enter');
      await page.locator('#stage[data-sheet="8"] canvas.prepared-sheet').waitFor();
      await page.locator('#fit').click();
      await page.locator('#stage[data-sheet="8"] img.prepared-sheet').waitFor();
      assert.equal(await page.locator('#stage canvas.prepared-sheet').count(),0);
      assert.equal(hits.filter(p=>p==='8/thumb.png').length,1);
      assert.equal(hits.filter(p=>p==='8/fit.png').length,1);
      assert.deepEqual(errors,[]);
      console.log('PASS one thumbnail shared across views and one fit upgrade');
    } finally {
      for(const gate of gates)gate.resolve();
      await context.close();
    }
  }
  if (adminAssignment) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 },
      extraHTTPHeaders: { 'X-Prepared-Smoke': 'candidate-admin-assignment' } });
    try {
      const page = await context.newPage();
      await page.goto(site);
      await page.locator('#stage .prepared-sheet').waitFor();
      await page.getByRole('button', { name: 'Arrow', exact: true }).click();
      const sheet = await page.locator('#paper').boundingBox();
      await page.mouse.move(sheet.x + sheet.width * 0.35, sheet.y + sheet.height * 0.35);
      await page.mouse.down();
      await page.mouse.move(sheet.x + sheet.width * 0.55, sheet.y + sheet.height * 0.55, { steps: 4 });
      await page.mouse.up();
      const options = await openAssigneePicker(page);
      const people = await options.evaluateAll(list => list.map(option => option.dataset.assigneeId));
      assert(people.includes(assigneeAdmin.id), 'The eligible ERP admin should be selectable');
      assert(people.includes(assigneeEmployee.id));
      assert(!people.includes(actor) && !people.includes(outsideAdmin.id));
      await pickAssignee(page,assigneeAdmin.id);
      await page.locator('#instruction').fill('Check the corrected drawing');
      const sent = page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith('/issues'));
      await page.locator('#assignSubmit').click();
      const response = await sent;
      assert.equal(response.status(), 200);
      assert.equal(response.request().postDataJSON().assignee, assigneeAdmin.id);
      await page.locator('#detail').getByText(assigneeAdmin.name).waitFor();
      console.log('PASS eligible admin in the markup picker, exact ID assigned, owner and out-of-project admin excluded');
    } finally { await context.close(); }
  }
  if (revisit) {
    const tag = revisit === 'baseline' ? 'baseline-revisit' : 'candidate-revisit';
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 },
      extraHTTPHeaders: { 'X-Prepared-Smoke': tag } });
    try {
      const page = await context.newPage();
      const sheet = number => page.locator(`[data-sheet="${number}"]`);
      const loaded = number => sheet(number).locator('.prepared-sheet[style*="visibility: visible"]');
      const scroll = async number => {
        await sheet(number).evaluate(element => {
          const viewport = element.closest('#viewport');
          viewport.scrollTop += element.getBoundingClientRect().top - viewport.getBoundingClientRect().top - 8;
        });
        await loaded(number).waitFor({ state: 'visible', timeout: 5000 });
      };
      await page.goto(site);
      await loaded(1).waitFor();
      await scroll(92);
      assert.equal(await loaded(1).count(), 1, 'The first loaded page disappeared after scrolling offscreen');
      for (let number = 2; number < 92; number++) await scroll(number);
      assert.equal(await page.locator('#sheetFrame .prepared-sheet[style*="visibility: visible"]').count(), 92, 'Every loaded sheet should stay attached after scrolling');
      assert.equal(revisitFirstFailure, false, 'Expected to exercise an automatic later-sheet retry');
      assert.equal(revisitFitRequests.get(2), 2);
      assert.equal([...revisitFitRequests.values()].reduce((sum, count) => sum + count, 0), 93);

      // A revisit must work even when the prepared image endpoint is unavailable.
      revisitHold = true;
      for (const number of [1, 92, 46, 1, 71, 92, 2, 1, 92, 1]) await scroll(number);
      await page.locator('#singlePage').click();
      for (const number of [92, 1, 46, 92, 1]) {
        await page.getByRole('button', { name: `Sheet ${number}`, exact: true }).click();
        await loaded(number).waitFor();
      }
      const red = await loaded(1).evaluate(image => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const ctx = canvas.getContext('2d');
        const x = Math.floor(image.naturalWidth * 0.6), y = Math.floor(image.naturalHeight * 0.65);
        ctx.drawImage(image, x, y, 1, 1, 0, 0, 1, 1);
        return [...ctx.getImageData(0, 0, 1, 1).data];
      });
      assert.deepEqual(red, [255, 0, 0, 255]);
      assert.equal([...revisitFitRequests.values()].reduce((sum, count) => sum + count, 0), 93);
      assert.equal(requests.get(tag) ?? 0, 0);
      const previousImage = await loaded(1).elementHandle();
      revisitHold = false;
      await page.locator('#revisions').selectOption(earlier);
      await page.locator(`[data-sheet="1"] .prepared-sheet[src*="${earlier}"][style*="visibility: visible"]`).waitFor();
      assert.equal(await previousImage.evaluate(image => image.isConnected), false);
      assert.equal(await previousImage.getAttribute('src'), null);
      assert.equal(await page.locator(`.sheet-tiles .prepared-sheet[src*="${revision}"]`).count(), 0);
      console.log('PASS 92 loaded sheets, one automatic fit retry, 15 revisits in both scrolling modes, zero refetches, revision cleanup');
    } finally { await context.close(); }
  }
  if (process.env.MGL_PREPARATION_GATE === '1') {
    const navigation = await browser.newContext({ viewport:{ width:1440, height:900 },
      extraHTTPHeaders:{ 'X-Prepared-Smoke':'candidate-navigation' } });
    let releaseSecond;
    try {
      const page = await navigation.newPage();
      let loads=0;
      const held = new Promise(resolve=>{releaseSecond=resolve;});
      const second = '**/prepared/2/fit.png';
      await page.route(second,async route=>{loads++;await held;await route.continue();});
      const requested=page.waitForRequest(second,{timeout:5000});
      await page.goto(site);
      await requested;
      assert.equal(await page.locator('#stage').getAttribute('data-sheet'),'1');
      await page.locator('#viewport').press('PageDown');
      await page.locator('#stage[data-sheet="2"][aria-busy="true"]').waitFor();
      await page.waitForFunction(()=>document.querySelector('#viewport').scrollTop>100);
      releaseSecond();
      await page.locator('#stage[data-sheet="2"]:not([aria-busy]) .prepared-sheet').waitFor();
      await page.emulateMedia({reducedMotion:'reduce'});
      await page.locator('#viewport').press('PageUp');
      assert.equal(await page.locator('#viewport').evaluate(view=>view.scrollTop),0);
      await page.locator('#nextPage').click();
      await page.locator('#stage[data-sheet="2"] .prepared-sheet').waitFor();
      assert.equal(loads,1);
      console.log('PASS one adjacent request, visible placeholder, PageDown, reduced-motion PageUp and reuse');
    } finally {
      releaseSecond?.();
      await navigation.close();
    }
    const tag = 'candidate-gate';
    phases.set(tag + revision, ['queued', 1]);
    phases.set(tag + earlier, ['queued', 1]);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 },
      extraHTTPHeaders: { 'X-Prepared-Smoke': tag } });
    try {
      const page = await context.newPage();
      const status = page.locator('#preparationMessage');
      const arrow = page.getByRole('button', { name: 'Arrow', exact: true });
      const corrections = page.locator('.app-header').getByRole('button', { name: 'Corrections', exact: true });
      await page.goto(site);
      await status.getByText('1 of 2 sheets ready').waitFor();
      assert(await page.locator('.paper-preview').isVisible());
      assert(await page.locator('#sheetFrame').isHidden());
      assert(await arrow.isHidden());
      assert(await corrections.isDisabled());
      assert.equal(assetRequests.get(tag) ?? 0, 0);
      assert.equal(requests.get(tag) ?? 0, 0);

      phases.set(tag + revision, ['queued', 2]);
      await status.getByText('2 of 2 sheets ready').waitFor();
      assert(await page.locator('#sheetFrame').isHidden());
      assert.equal(assetRequests.get(tag) ?? 0, 0);
      fitPause = new Promise(resolve => { releaseFit = resolve; });
      const firstFit = page.waitForRequest(req => req.url().includes('/prepared/1/fit.png'));
      phases.set(tag + revision, ['ready', 2]);
      await firstFit;
      assert(await page.locator('#sheetFrame').isHidden());
      assert(await arrow.isHidden());
      releaseFit();
      await page.locator('#stage .prepared-sheet').waitFor();
      assert(await page.locator('#drawingPreparation').isHidden());
      assert(await corrections.isEnabled());
      const scale = page.locator('#zoomLevel');
      const initialZoom = await scale.textContent();
      const canvas = await page.locator('#viewport').boundingBox();
      const initialSheet = await page.locator('#stage').boundingBox();
      await page.mouse.move(initialSheet.x + initialSheet.width / 2, initialSheet.y + initialSheet.height / 2);
      const distance = Math.round(canvas.height * 0.78);
      await page.mouse.wheel(0, distance);
      await page.locator('#stage[data-sheet="2"]').waitFor();
      assert.equal(await scale.textContent(), initialZoom);
      await page.mouse.wheel(0, -distance);
      await page.locator('#stage[data-sheet="1"]').waitFor();
      assert.equal(await scale.textContent(), initialZoom);
      await page.getByRole('button', { name: 'Fit sheet', exact: true }).click();
      await arrow.click();
      const sheet = await page.locator('#paper').boundingBox();
      await page.mouse.move(sheet.x + sheet.width * 0.35, sheet.y + sheet.height * 0.35);
      await page.mouse.down();
      await page.mouse.move(sheet.x + sheet.width * 0.55, sheet.y + sheet.height * 0.55, { steps: 4 });
      await page.mouse.up();
      await page.locator('#draft').waitFor();

      await page.locator('#viewOptions').click();
      await page.getByRole('button', { name: 'Compare revisions' }).click();
      await page.locator('#compareMessage').getByText('Waiting for both PDFs to be ready…').waitFor();
      assert(await page.locator('#compareGrid').isHidden());
      phases.set(tag + earlier, ['ready', 2]);
      await page.locator('#compareGrid').waitFor();
      assert.equal(requests.get(tag) ?? 0, 0);
      await page.locator('[data-close="compareDialog"]').click();
      await page.mouse.move(initialSheet.x + initialSheet.width / 2, initialSheet.y + initialSheet.height / 2);
      await page.keyboard.down('Control');
      try {
        await page.mouse.wheel(0, -100);
        await page.waitForFunction(before => parseFloat(document.getElementById('zoomLevel').textContent) > parseFloat(before), initialZoom);
        await page.mouse.wheel(0, 100);
        await page.waitForFunction(before => document.getElementById('zoomLevel').textContent === before, initialZoom);
      } finally {
        await page.keyboard.up('Control');
      }
      console.log('PASS preparation gate, plain wheel navigation and Control-wheel zoom, markup and comparison');
    } finally {
      releaseFit?.();
      await context.close();
    }

    const failed = 'candidate-failure';
    phases.set(failed + revision, ['partial', 1]);
    const retryContext = await browser.newContext({ extraHTTPHeaders: { 'X-Prepared-Smoke': failed } });
    try {
      const page = await retryContext.newPage();
      await page.goto(site);
      await page.getByText('1 of 2 sheets ready').waitFor();
      await page.waitForResponse(response => response.url().endsWith('/prepare') && response.status() === 200);
      assert(await page.locator('#sheetFrame').isHidden());
      assert(await page.getByRole('button', { name: 'Try again' }).isHidden());
      assert.equal(retries, 2);
      assert.equal(assetRequests.get(failed) ?? 0, 0);
      const failedFit = page.waitForResponse(response => response.url().endsWith('/fit.png') && response.status() === 503);
      phases.set(failed + revision, ['ready', 2]);
      await failedFit;
      assert(await page.locator('#sheetFrame').isHidden());
      await page.locator('#stage .prepared-sheet').waitFor();
      assert.equal(requests.get(failed) ?? 0, 0);
      assert(manifestErrors < 0 && fitErrors < 0);
      console.log('PASS retries legacy partial job, transient manifest failure and failed fit image without clicks');
    } finally { await retryContext.close(); }
  }
  for (let run = 0; !overview && !revisit && !adminAssignment && !zoomRetry && run < 3; run++) {
    for (const build of run % 2 ? ['candidate', 'baseline'] : ['baseline', 'candidate']) {
      const ready = build === 'candidate', tag = build + run;
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2,
        extraHTTPHeaders: { 'X-Prepared-Smoke': tag } });
      try {
        const page = await context.newPage();
        await page.addInitScript(ready => {
          const start = performance.now();
          function frame() {
            const root = document.querySelector('[data-sheet="1"]');
            const selector = ready ? '.prepared-sheet' : 'canvas';
            if ([...root?.querySelectorAll(selector) ?? []].some(node => node.style.visibility === 'visible')) {
              window.firstPaintMs = Math.round(performance.now() - start);
              return;
            }
            requestAnimationFrame(frame);
          }
          requestAnimationFrame(frame);
        }, ready);
        await page.goto(site);
        await page.waitForFunction(() => window.firstPaintMs);
        if (ready) {
          const displayed = page.locator('[data-sheet="1"] .prepared-sheet');
          const red = await displayed.evaluate(image => {
            const canvas = document.createElement('canvas');
            canvas.width = image.naturalWidth;
            canvas.height = image.naturalHeight;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(image, 0, 0);
            return [...ctx.getImageData(Math.round(canvas.width * 0.6), Math.round(canvas.height * 0.65), 1, 1).data];
          });
          assert.deepEqual(red, [255, 0, 0, 255]);
          await page.getByRole('button', { name: 'Sheet 2', exact: true }).click();
          await page.locator('[data-sheet="2"] .prepared-sheet').waitFor();
          assert.equal(requests.get(tag) ?? 0, 0);
        }
        console.log(JSON.stringify({ build, run: run + 1, paintMs: await page.evaluate(() => window.firstPaintMs),
          originalRequests: requests.get(tag) ?? 0 }));
        if (ready && run === 0) {
          await page.locator('#singlePage').click();
          await page.locator('#zoomLevel').click();
          await page.locator('#viewerValue').fill('300');
          await page.locator('#viewerValue').press('Enter');
          await page.waitForFunction(() => document.querySelector('[data-sheet="2"] canvas[style*="visibility: visible"]'));
          assert((requests.get(tag) ?? 0) > 0, 'Deep zoom should refine the prepared image from the original PDF');
        }
      } finally { await context.close(); }
    }
  }
} finally {
  await browser?.close();
  native.kill();
  server?.close();
}

async function checkZoomRecovery(browser, site) {
  const live = zoomRetry === 'live';
  const published = 'https://mgl-review.pages.dev';
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 },
    extraHTTPHeaders: live ? {} : { 'X-Prepared-Smoke': 'candidate-zoom' } });
  try {
    // Read the published viewer with a synthetic document. All API requests
    // stay on loopback, including original ranges and the prepared PNGs.
    if (live) await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== published) return route.abort();
      if (url.pathname.startsWith('/api/')) {
        const response = await route.fetch({ url: new URL(site).origin + url.pathname + url.search,
          headers: { ...request.headers(), 'x-prepared-smoke': 'candidate-zoom' }, maxRedirects: 0 });
        return route.fulfill({ response });
      }
      if (request.method() === 'GET' && (url.pathname === drawingPath || url.pathname.startsWith('/static/'))) {
        return route.continue();
      }
      return route.abort();
    });
    const page = await context.newPage();
    const calls = [], errors = [];
    page.on('pageerror', error => errors.push(error.message));
    let status = 503, holdRaster;
    await page.route('**/api/revisions/*/raster', async route => {
      const job = route.request().postDataJSON();
      calls.push({ job, time: performance.now() });
      if (holdRaster) await holdRaster.promise;
      if (status) return route.fulfill({ status, headers: { 'Retry-After': '2' } });
      const result = await fetch(`${origin}/render/${revision}`, { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...job, pages: 2 }) });
      await route.fulfill({ status: result.status, contentType: 'image/png', body: Buffer.from(await result.arrayBuffer()) });
    });
    await page.goto(live ? published + drawingPath : site);
    const preview = page.locator('[data-sheet="1"] img.prepared-sheet');
    await preview.waitFor();
    await page.locator('#singlePage').click();
    const zoom = async (value, expectRequest = true) => {
      const requested = expectRequest && page.waitForRequest('**/api/revisions/*/raster');
      await page.locator('#zoomLevel').click();
      await page.locator('#viewerValue').fill(String(value));
      await page.locator('#viewerValue').press('Enter');
      await requested;
    };
    const bar = page.getByRole('progressbar', { name: 'Sharpening visible PDF', includeHidden: true });
    const drawing = page.locator('#documents');
    const tab = await drawing.boundingBox();
    assert(await bar.isHidden());
    await zoom(300);
    await delay(500);
    assert(await preview.isVisible());
    assert(await bar.isVisible(), 'Show pending detail during a native retry');
    const pending = await bar.evaluate(el => ({
      percent: Number(el.getAttribute('aria-valuenow')),
      fill: getComputedStyle(el, '::before').transform,
      sweep: getComputedStyle(el, '::after').content,
      origin: getComputedStyle(el, '::before').transformOrigin
    }));
    assert(pending.percent > 0 && pending.percent < 100);
    assert.equal(pending.sweep, 'none');
    assert(pending.origin.startsWith('0px '));
    await delay(350);
    assert.equal(await bar.evaluate(el => getComputedStyle(el, '::before').transform), pending.fill,
      'A paused request must not advance the bar');
    assert(await page.locator('#sheetProgress').isHidden());
    assert.deepEqual(await drawing.boundingBox(), tab);
    const line = await bar.boundingBox();
    assert(line.height === 4 && line.x >= tab.x && line.x + line.width <= tab.x + tab.width &&
      line.y + line.height === tab.y + tab.height);
    await page.evaluate(() => {
      const bar = document.querySelector('#detailProgress');
      window.completed = [];
      window.tabShows = 0;
      new MutationObserver(() => { if (!bar.hidden) window.tabShows++; })
        .observe(bar, {attributes:true, attributeFilter:['hidden']});
      new MutationObserver(() => {
        if (bar.getAttribute('aria-valuenow') === '100') {
          const tiles = [...document.querySelectorAll('#tiles canvas')];
          window.completed.push(tiles.length > 0 && tiles.every(t => t.hasAttribute('data-painted')));
        }
      }).observe(bar, {attributes:true, attributeFilter:['aria-valuenow']});
    });
    assert.equal(await page.locator('#toast').textContent(), '');
    assert.equal(calls.length, 1);
    // Split the real PNG returned on retry into two reads. No byte events
    // should be inferred from time spent waiting for the second half.
    await page.evaluate(() => {
      const fetchOriginal = window.fetch;
      window.fetch = async (...args) => {
        const response = await fetchOriginal(...args);
        if (!response.url.endsWith('/raster') || !response.ok) return response;
        window.fetch = fetchOriginal;
        const png = new Uint8Array(await response.arrayBuffer()), mid = Math.floor(png.length / 2);
        const body = new ReadableStream({start(controller) {
          controller.enqueue(png.subarray(0, mid));
          window.finishPNG = () => {controller.enqueue(png.subarray(mid));controller.close();};
        }});
        return new Response(body, {headers:{'Content-Type':'image/png','Content-Length':String(png.length)}});
      };
    });
    status = 0;
    await page.waitForFunction(() => window.finishPNG && Number(document.querySelector('#detailProgress').ariaValueNow)>=49,
      null, {timeout:8000});
    await delay(250);
    const half = Number(await bar.getAttribute('aria-valuenow'));
    assert(half>=49 && half<=50);
    assert.equal(await page.locator('#tiles canvas[data-painted]').count(),0);
    await page.evaluate(() => window.finishPNG());
    console.log('PASS stationary left edge and half of PNG received', {half});
    await page.waitForFunction(() => {
      const tiles = [...document.querySelectorAll('[data-sheet="1"] canvas')];
      return tiles.length && tiles.every(tile => tile.style.visibility === 'visible' && tile.hasAttribute('data-painted'));
    }, null, { timeout: 8000 });
    const elapsed = Math.round(calls[1].time - calls[0].time);
    assert(elapsed >= 1950, 'Retry-After was ignored');
    assert.deepEqual(calls[1].job, calls[0].job);
    const pixels = await page.locator('[data-sheet="1"] canvas').evaluateAll(tiles => tiles.map(tile =>
      [...tile.getContext('2d').getImageData(tile.width >> 1, tile.height >> 1, 1, 1).data]));
    assert(pixels.some(([r,g,b,a]) => b === 255 && r === 0 && g === 0 && a === 255));
    assert.equal(await page.locator('#zoomLevel').textContent(), '300%');
    assert.equal(await page.locator('#toast').textContent(), '');
    console.log('PASS automatic zoom recovery', { elapsed, tiles: pixels.length });
    await bar.waitFor({state:'hidden'});
    assert.deepEqual(await page.evaluate(() => window.completed), [true]);

    // Drag far enough to expose a new strip while retaining part of the sharp viewport.
    const viewport = await page.locator('#viewport').boundingBox();
    const x = viewport.x + viewport.width / 2, y = viewport.y + viewport.height - 60;
    const top = await page.locator('#viewport').evaluate(v => v.scrollTop);
    holdRaster = Promise.withResolvers();
    try {
      const requested = page.waitForRequest('**/api/revisions/*/raster', {timeout:5000});
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x, y - 410, {steps:5});
      await bar.waitFor({timeout:2000});
      await page.waitForFunction(() => Number(document.querySelector('#detailProgress').ariaValueNow)>0);
      const cached = Number(await bar.getAttribute('aria-valuenow'));
      await page.mouse.up();
      await requested;
      const counts = await page.locator('#tiles canvas').evaluateAll(tiles =>
        [tiles.filter(t => t.hasAttribute('data-painted')).length, tiles.length]);
      const percent = Math.floor(100 * counts[0] / counts[1]);
      assert(percent > 0 && percent < 100);
      assert.equal(cached, percent);
      assert(Number(await bar.getAttribute('aria-valuenow')) >= cached);
      const color = await bar.evaluate(el => getComputedStyle(el, '::before').backgroundColor);
      const [red, green, blue] = color.match(/\d+/g).map(Number);
      assert(green > red && green > blue);
      if (process.env.MGL_DETAIL_SHOT) {
        await delay(200);
        await page.locator('#app .app-header').screenshot({path:process.env.MGL_DETAIL_SHOT});
      }
      console.log('PASS PDF tab on pan', {counts, percent, color, width:line.width, height:line.height});
      // Holding Pan delays the reveal even after all canvases have pixels.
      await page.mouse.down();
    } finally {
      holdRaster.resolve();
      holdRaster = null;
    }
    await page.waitForFunction(() => [...document.querySelectorAll('#tiles canvas')].every(t => t.rasterReady));
    assert(await bar.isVisible());
    assert.notEqual(await bar.getAttribute('aria-valuenow'), '100');
    await page.mouse.up();
    await bar.waitFor({state:'hidden'});
    assert.deepEqual(await page.evaluate(() => window.completed), [true,true]);
    const afterPan = calls.length;
    await page.locator('#viewport').evaluate((v, top) => v.scrollTop = top, top);
    await delay(400);
    assert.equal(calls.length, afterPan, 'Returning to cached tiles started new work');
    assert.equal(await page.evaluate(() => window.tabShows), 1, 'Cached pan flashed the tab');
    assert(await bar.isHidden());

    status = 429;
    await zoom(600);
    await delay(200);
    const before = calls.length;
    await zoom(200, false);
    await delay(300);
    assert.equal(calls.length, before, 'Changing zoom bypassed the shared cooldown');
    assert(await bar.isVisible());
    await page.getByRole('button', { name: 'Fit sheet', exact: true }).click();
    await bar.waitFor({state:'hidden'});
    await delay(2200);
    assert.equal(calls.length, before, 'Obsolete zoom retried after Fit');
    assert(await preview.isVisible());
    assert.equal(await page.locator('#toast').textContent(), '');
    status = 401;
    await zoom(600);
    await page.locator('#toast').filter({ hasText: 'Sign in again to read this PDF' }).waitFor();
    const denied = calls.length;
    await delay(2200);
    assert.equal(calls.length, denied, 'Unauthorized request retried');
    assert(await bar.isHidden());
    assert.deepEqual(await page.evaluate(() => window.completed), [true,true], 'Cancelled or failed detail showed 100%');
    assert.deepEqual(errors, []);
    console.log('PASS cancelled obsolete zoom, preserved sign-in error');
    await checkPaintProgress(context, live ? published + drawingPath : site);
  } finally { await context.close(); }
}

// Use one PDF.js batch so completed tile counts alone cannot pass this test.
async function checkPaintProgress(context, site) {
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([800, 1200]);
  const paths = Array.from({length: 120000}, (_, i) => {
    const x = i * 137 % 750, y = i * 197 % 1150;
    return `${x} ${y} m ${x+30} ${y+42} l S\n`;
  }).join('');
  sheet.node.addContentStream(pdf.context.register(pdf.context.flateStream(paths)));
  const bytes = Buffer.from(await pdf.save());
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/bootstrap**', route => route.fulfill({json:{
    me:{id:actor, name:'Reviewer', role:'reviewer'}, employees:[], documentId,
    documents:[{id:documentId, title:'A-101 Floor plan', owner:actor}],
    workspace:{revision, members:[actor], revisions:[{id:revision}], issues:[], seq:0,
      manifest:{total_pages:1, bytes:bytes.length, preparation_state:'ready', prepared_pages:[[1,800,1200,1]]}}
  }}));
  await page.route('**/original', route => {
    const [,start,end] = route.request().headers().range.match(/bytes=(\d+)-(\d+)/).map(Number);
    return route.fulfill({status:206, headers:{'Content-Range':`bytes ${start}-${end}/${bytes.length}`},
      body:bytes.subarray(start,end+1)});
  });
  await page.goto(site);
  await page.locator('#stage .prepared-sheet').waitFor();
  for (const zoom of [300,500]) {
    await page.evaluate(() => {
      const bar = document.getElementById('detailProgress');
      window.fills = [];
      window.record?.disconnect();
      window.record = new MutationObserver(() => {
        if (bar.hidden) return;
        const tiles = [...document.querySelectorAll('#tiles canvas')];
        window.fills.push({value: Number(bar.ariaValueNow), ready: tiles.filter(t => t.rasterReady).length,
          painted: tiles.filter(t => t.hasAttribute('data-painted')).length, total:tiles.length,
          scale:new DOMMatrix(getComputedStyle(bar,'::before').transform).a});
      });
      window.record.observe(bar, {attributes:true, attributeFilter:['aria-valuenow']});
    });
    await page.locator('#zoomLevel').click();
    await page.locator('#viewerValue').fill(String(zoom));
    await page.locator('#viewerValue').press('Enter');
    await page.waitForFunction(() => window.fills.at(-1)?.value === 100, null, {timeout:15000});
    const samples = await page.evaluate(() => window.fills);
    const values = samples.map(s => s.value);
    assert.equal(values[0], 0);
    assert.deepEqual(values, values.toSorted((a,b) => a-b));
    assert(samples.every(s => s.scale >= 0 && s.scale <= 1 && Math.abs(s.scale*100-s.value)<1.01));
    assert(samples.at(-1).total > 0 && samples.at(-1).painted === samples.at(-1).total);
    const intermediate = new Set(samples.filter(s => !s.ready && s.value > 2 && s.value < 98).map(s => s.value));
    console.log('PDF.js operator progress', {zoom, values, intermediate:intermediate.size});
    assert(intermediate.size >= 2, 'Expected multiple real drawing updates before any tile finished');
    await page.locator('#detailProgress').waitFor({state:'hidden'});
  }
  assert.deepEqual(errors, []);
  await page.close();
}
