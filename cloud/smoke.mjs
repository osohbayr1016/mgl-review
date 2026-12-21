import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';
import { chromium } from 'playwright';
import { pickAssignee } from './assignee-picker-test.mjs';

const baseURL = process.env.MGL_REVIEW_TEST_ORIGIN || 'https://mgl-review.pages.dev';
const expectLive = process.env.MGL_REVIEW_EXPECT_LIVE === '1';
const complex = process.env.MGL_REVIEW_TEST_COMPLEX_PDF === '1';
const native = process.env.MGL_REVIEW_TEST_NATIVE_PDF === '1';
const { accounts } = JSON.parse(await readFile(new URL('.wrangler/accounts.local.json', import.meta.url), 'utf8'));
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined) });

function fixture(text, complexSheet = false) {
  const boxes = [
    '[0 0 700 500] /CropBox [10 20 610 420] /Rotate 90',
    '[0 0 600 350]',
    '[0 0 420 480]',
    '[0 0 612 792]'
  ];
  const kids = boxes.map((_, index) => `${4 + index * 2} 0 R`);
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${kids.length} /Kids [${kids.join(' ')}] >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ];
  for (const [index, box] of boxes.entries()) {
    const label = index === 0 ? text : `Synthetic sheet ${index + 1}`;
    const background = '0.05 0.2 0.8 rg 20 50 560 325 re f\n';
    const detail = complexSheet && index === 1
      ? 'q 1 0 0 1 30 44 cm 1 w 0 G 0 0 m 2 2 l S Q\n'.repeat(native ? 1450000 : 130000) : '';
    const stream = `${background}${detail}1 1 1 rg BT /F1 20 Tf 45 130 Td (${label}) Tj ET\n`;
    const packed = native && detail ? deflateSync(stream) : null;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox ${box} /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + index * 2} 0 R >>`,
      packed ? `<< /Length ${packed.length} /Filter /FlateDecode >>\nstream\n${packed.toString('latin1')}\nendstream` :
        `<< /Length ${stream.length} >>\nstream\n${stream}endstream`
    );
  }
  let document = '%PDF-1.4\n';
  const offsets = objects.map((object, i) => {
    const offset = document.length;
    document += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const size = objects.length + 1;
  document += `xref\n0 ${size}\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${document.length}\n%%EOF\n`;
  return { name: 'synthetic-test.pdf', mimeType: 'application/pdf', buffer: Buffer.from(document, 'latin1') };
}

async function expectStatus(responsePromise, status) {
  const response = await responsePromise;
  assert.equal(response.status(), status, `${response.url()} returned ${response.status()}: ${response.ok() ? '' : (await response.text()).slice(0, 200)}`);
  return response;
}

async function signIn(context, id) {
  const account = accounts.find(item => item.id === id);
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => console.error(`${id} browser: ${error.message}`));
  await page.goto('/');
  await page.locator('#account').fill(account.id);
  await page.locator('#token').fill(account.token);
  const login = page.waitForResponse(response => response.url().endsWith('/api/login'));
  await page.getByRole('button', { name: 'Sign in' }).click();
  const response = await expectStatus(login, 200);
  assert.match(await response.headerValue('set-cookie'), /Secure; HttpOnly; SameSite=Strict/);
  await page.locator('#app').waitFor();
  return page;
}

try {
  const [reviewer, employee, observer] = await Promise.all(Array.from({ length: 3 }, () => browser.newContext({ baseURL })));
  const health = await expectStatus(reviewer.request.get('/healthz'), 200);
  assert.deepEqual(await health.json(), { status: 'ok', database: 'd1', files: 'r2' });
  await expectStatus(reviewer.request.get('/api/bootstrap'), 401);
  await expectStatus(reviewer.request.post('/api/login', { data: {} }), 403);
  const [reviewPage, employeePage, observerPage] = await Promise.all([signIn(reviewer, 'reviewer'), signIn(employee, 'architect'), signIn(observer, 'observer')]);
  console.log('PASS HTTPS, D1/R2 health, sign-in and request protection');

  const original = fixture('MGL Synthetic Drawing', complex || native);
  const title = `Synthetic review smoke ${new Date().toISOString()}`;
  // This scenario needs a pre-existing restricted document for its denial checks.
  const query = new URLSearchParams({ title, member:'architect' });
  const initialUpload = await expectStatus(reviewer.request.post('/api/upload?' + query, {
    headers:{ 'X-MGL-Review':'1', 'X-MGL-PDF-Pages':'4', 'Content-Type':'application/pdf' }, data:original.buffer
  }), 200);
  const { document: doc, revision } = await initialUpload.json();
  let upload;
  await reviewPage.reload();
  await reviewPage.locator(`#catalogList a[href="/projects/${doc}"]`).click();
  const originalURL = `/api/revisions/${revision}/original`;
  const anonymous = await browser.newContext({ baseURL });
  await expectStatus(anonymous.request.get(originalURL), 401);
  await expectStatus(observer.request.get(originalURL), 404);
  await expectStatus(observer.request.get(`/api/documents/${doc}/workspace`), 404);
  const full = await expectStatus(employee.request.get(originalURL), 200);
  assert.deepEqual(await full.body(), original.buffer);
  const manifest = await (await expectStatus(employee.request.get(`/api/revisions/${revision}/manifest`), 200)).json();
  assert.equal(manifest.source_sha256, createHash('sha256').update(original.buffer).digest('hex'));
  const range = await expectStatus(employee.request.get(originalURL, { headers: { Range: 'bytes=0-7' } }), 206);
  assert.equal(range.headers()['content-range'], `bytes 0-7/${original.buffer.length}`);
  assert.deepEqual(await range.body(), original.buffer.subarray(0, 8));
  await expectStatus(employee.request.get(originalURL, { headers: { Range: `bytes=${original.buffer.length}-` } }), 416);
  await reviewPage.waitForFunction(url => document.getElementById('original').getAttribute('href') === url, originalURL);
  await reviewPage.waitForFunction(() => {
    const overlay = document.querySelector('#overlay');
    return overlay?.getAttribute('viewBox') === '0 0 400 600' && [...document.querySelectorAll('#tiles canvas')].some(canvas => {
      if (canvas.style.visibility !== 'visible') return false;
      const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      return pixels.some((value, index) => index % 4 === 0 && value < 120);
    });
  });
  const tilesMatch = await reviewPage.evaluate(async id => {
    const pdf = await import('/static/browser-pdf.mjs');
    const sheet = await pdf.sheet(id, 1);
    const level = sheet.levels.find(item => item.scale === 2);
    const points = [[0, 0], [1, 0], [0, 1], [1, 1]];
    const render = async ([x, y]) => {
      const canvas = document.createElement('canvas');
      await pdf.tile(id, 1, level, x, y, canvas, new AbortController().signal);
      const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      canvas.width = canvas.height = 0;
      return pixels;
    };
    const group = await Promise.all(points.map(render));
    for (const [index, point] of points.entries()) {
      const individual = await render(point);
      if (individual.length !== group[index].length) return false;
      if (individual.some((pixel, offset) => pixel !== group[index][offset])) return false;
    }
    return true;
  }, revision);
  assert(tilesMatch, 'Batched tiles should match independent tile renders on a rotated, cropped PDF');
  await reviewPage.locator('#search').fill('Synthetic Drawing');
  await reviewPage.getByRole('button', { name: 'Find', exact: true }).click();
  await reviewPage.locator('#searchResults button', { hasText: 'MGL Synthetic Drawing' })
    .waitFor({ timeout: native ? 65000 : 15000 });
  console.log('PASS PDF upload, private download and ranges, cropped/rotated drawing, and text search');

  const sheetsPanel = reviewPage.locator('#pages');
  const resizeHandle = reviewPage.getByRole('separator', { name: 'Resize Sheets panel' });
  const sheetWidth = () => sheetsPanel.evaluate(panel => panel.getBoundingClientRect().width);
  const dragSheets = async distance => {
    const grip = await resizeHandle.boundingBox();
    const x = grip.x + grip.width / 2, y = grip.y + grip.height / 2;
    await reviewPage.mouse.move(x, y);
    await reviewPage.mouse.down();
    await reviewPage.mouse.move(x + distance, y, { steps: 5 });
    await reviewPage.mouse.up();
  };
  const initialWidth = await sheetWidth();
  await dragSheets(112);
  assert.equal(await sheetWidth(), initialWidth + 112);

  const desktop = reviewPage.viewportSize();
  await reviewPage.setViewportSize({ ...desktop, height: 480 });
  const sheetList = sheetsPanel.locator('.page-content');
  const list = await sheetList.evaluate(element => {
    const { right, top } = element.getBoundingClientRect();
    element.scrollTop = 0;
    return { right, top, scrollbar: element.offsetWidth - element.clientWidth, overflow: element.scrollHeight - element.clientHeight };
  });
  assert(list.overflow > 0, 'The Sheets list needs to overflow to exercise its scrollbar');
  const grip = await resizeHandle.boundingBox();
  const scrollX = list.right - Math.min(2, list.scrollbar / 2);
  const scrollY = grip.y + grip.height / 2;
  if (list.scrollbar > 0) {
    await reviewPage.mouse.move(scrollX, list.top + 8);
    await reviewPage.mouse.down();
    await reviewPage.mouse.move(scrollX, scrollY, { steps: 5 });
    await reviewPage.mouse.up();
    assert(await sheetList.evaluate(element => element.scrollTop) > 0, 'Dragging the Sheets scrollbar should scroll the list');
    assert.equal(await sheetWidth(), initialWidth + 112);
  }
  assert(grip.x >= list.right, 'The resize handle must sit outside the Sheets scroll area');
  await reviewPage.mouse.move(list.right - list.scrollbar - 8, scrollY);
  await reviewPage.mouse.wheel(0, -list.overflow);
  await reviewPage.waitForFunction(() => document.querySelector('#pages .page-content').scrollTop === 0);
  await reviewPage.mouse.wheel(0, list.overflow);
  await reviewPage.waitForFunction(() => document.querySelector('#pages .page-content').scrollTop > 0);
  assert.equal(await sheetWidth(), initialWidth + 112);
  await dragSheets(-64);
  assert.equal(await sheetWidth(), initialWidth + 48);
  await reviewPage.setViewportSize(desktop);
  await resizeHandle.press('ArrowRight');
  const savedWidth = await sheetWidth();
  assert.equal(savedWidth, initialWidth + 64);
  await reviewPage.reload();
  await resizeHandle.waitFor();
  assert.equal(await sheetWidth(), savedWidth);
  await reviewPage.locator('#documents').selectOption(doc);
  await reviewPage.waitForFunction(url => document.getElementById('original').getAttribute('href') === url, originalURL);
  console.log('PASS Sheets scrollbar and wheel scroll independently of drag and keyboard resizing, with width saved after reload');

  const viewport = reviewPage.locator('#viewport');
  const current = (number, viewBox) => reviewPage.waitForFunction(([pageNumber, expected]) => {
    const stage = document.querySelector(`#stage[data-sheet="${pageNumber}"]`);
    return stage && (!expected || stage.querySelector('#overlay')?.getAttribute('viewBox') === expected);
  }, [number, viewBox]);
  await current(1);
  if (await reviewPage.locator('#singlePage').count()) {
    await reviewPage.locator('#singlePage').click();
    assert.equal(await reviewPage.locator('.sheet-stage:visible').count(), 1);
    await reviewPage.locator('#lastPage').click();
    await current(4);
    assert.equal(await reviewPage.locator('#lastPage').isDisabled(), true);
    await reviewPage.locator('#pageNumber').click();
    await reviewPage.locator('#viewerValue').fill('2');
    await reviewPage.locator('#viewerValue').press('Enter');
    await current(2);
    await reviewPage.locator('#zoomLevel').click();
    await reviewPage.locator('#viewerValue').fill('125');
    await reviewPage.locator('#viewerValue').press('Enter');
    assert.equal(await reviewPage.locator('#zoomLevel').textContent(), '125%');
    await reviewPage.locator('#firstPage').click();
    await current(1);
    await reviewPage.locator('#continuousPages').click();
    assert.equal(await reviewPage.locator('.sheet-stage:visible').count(), 4);
    await reviewPage.locator('#fit').click();
    const measure = async tool => {
      await reviewPage.locator(tool).click();
      const box = await reviewPage.locator('#overlay').boundingBox();
      await reviewPage.mouse.move(box.x + 60, box.y + 60);
      await reviewPage.mouse.down();
      await reviewPage.mouse.move(box.x + 160, box.y + 60);
      await reviewPage.mouse.up();
    };
    await reviewPage.locator('#calibrate').click();
    await measure('#scalePick');
    await reviewPage.locator('#scaleLength').fill('1000');
    await reviewPage.locator('#scaleLength').press('Enter');
    await measure('#measure');
    assert.equal(await reviewPage.locator('#overlay .measurement text').textContent(), '1000.0 mm');
    await reviewPage.locator('#fit').click();
    console.log('PASS single and continuous views, first and last, sheet jump, exact zoom and calibrated measurement');
  }
  const box = await viewport.boundingBox();
  const zoom = await reviewPage.locator('#zoomLevel').textContent();
  const paper = await reviewPage.locator('#stage').boundingBox();
  const paperX = paper.x + paper.width / 2, paperY = paper.y + paper.height / 2;
  await reviewPage.mouse.move(paperX, paperY);
  await reviewPage.keyboard.down('Control');
  try {
    await reviewPage.mouse.wheel(0, -100);
    await reviewPage.waitForFunction(before => parseFloat(document.querySelector('#zoomLevel').textContent) > parseFloat(before), zoom);
    await current(1);
    const enlarged = await reviewPage.locator('#zoomLevel').textContent();
    await reviewPage.mouse.wheel(0, 100);
    await reviewPage.waitForFunction(before => parseFloat(document.querySelector('#zoomLevel').textContent) < parseFloat(before), enlarged);
  } finally {
    await reviewPage.keyboard.up('Control');
  }
  await current(1);
  const restoredZoom = await reviewPage.locator('#zoomLevel').textContent();
  const beforeShiftScroll = await viewport.evaluate(el => el.scrollTop);
  await reviewPage.keyboard.down('Shift');
  try {
    await reviewPage.mouse.wheel(0, 65);
  } finally {
    await reviewPage.keyboard.up('Shift');
  }
  await reviewPage.waitForFunction(before => document.querySelector('#viewport').scrollTop > before, beforeShiftScroll);
  assert.equal(await reviewPage.locator('#zoomLevel').textContent(), restoredZoom);
  await current(1);
  await reviewPage.locator('#fit').click();

  await reviewPage.mouse.move(paperX, paperY);
  await reviewPage.mouse.wheel(0, Math.round(box.height * 0.78));
  await current(2, '0 0 600 350');
  assert.equal(await reviewPage.locator('#pageNumber').textContent(), '2 / 4');
  assert.equal(await reviewPage.locator('#zoomLevel').textContent(), zoom);
  assert.equal(await reviewPage.locator('.sheet-stage[data-sheet="4"] canvas').count(), 0);
  await reviewPage.mouse.wheel(0, -box.height);
  await current(1);
  assert.equal(await reviewPage.locator('#zoomLevel').textContent(), zoom);
  await reviewPage.locator('#fit').click();
  await reviewPage.waitForFunction(() => {
    const tiles = [...document.querySelectorAll('#stage[data-sheet="1"] canvas')];
    return tiles.some(tile => Number(tile.style.zIndex) > 0) && tiles.every(tile => tile.style.visibility === 'visible');
  });
  const firstSheetTiles = await reviewPage.evaluateHandle(() => [...document.querySelectorAll('#stage[data-sheet="1"] canvas')]);
  await viewport.focus();
  await reviewPage.keyboard.press('End');
  await current(4);
  await reviewPage.waitForFunction(() => !document.querySelector('.sheet-stage[data-sheet="1"] canvas'));
  await reviewPage.keyboard.press('Home');
  await current(1);
  await reviewPage.locator('#fit').click();
  await reviewPage.waitForFunction(tiles => {
    const detail = tiles.filter(tile => Number(tile.style.zIndex) > 0);
    return detail.length > 0 && detail.every(tile =>
      tile.closest('#stage[data-sheet="1"]') && tile.width > 0 && tile.style.visibility === 'visible');
  }, firstSheetTiles);
  await firstSheetTiles.dispose();
  await reviewPage.locator('#nextPage').click();
  await current(2);
  if (complex || native) {
    await reviewPage.locator('#stage[data-sheet="2"] canvas').first().waitFor();
    if (complex) assert(reviewPage.workers().some(worker => worker.url().includes('/pdfium/')));
  }
  if (native) {
    const raster = `/api/revisions/${revision}/raster`;
    const headers = { 'X-MGL-Review': '1' };
    const job = { page: 2, geometry: { width: 600, height: 350, view: [0, 0, 600, 350], rotation: 0 },
      scale: .25, region: { width: 150, height: 88, offset: [0, 0] } };
    const rendered = await expectStatus(reviewer.request.post(raster, { headers, data: job }), 200);
    assert.equal(rendered.headers()['content-type'], 'image/png');
    assert.equal(rendered.headers()['cache-control'], 'private, no-store');
    await expectStatus(anonymous.request.post(raster, { headers, data: job }), 401);
    await expectStatus(observer.request.post(raster, { headers, data: job }), 404);
    await expectStatus(employee.request.post(raster, { headers, data: { ...job, page: 5 } }), 400);
    console.log('PASS private native PNG, cached-region authorization, and invalid-page rejection');
  }
  console.log('PASS Control-wheel zoom, plain and Shift-wheel scrolling over the drawing, keyboard navigation and exact tile reuse on return');

  if (expectLive) {
    const leaked = await observerPage.evaluate(doc => new Promise(resolve => {
      const url = new URL('/api/documents/' + doc + '/live', location.href);
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      const socket = new WebSocket(url);
      socket.onopen = () => { socket.close(); resolve(true); };
      socket.onclose = () => resolve(false);
    }), doc);
    assert.equal(leaked, false, 'Nonmembers cannot join a live drawing');
    await employeePage.reload();
    await employeePage.locator(`#catalogList a[href="/projects/${doc}"]`).click();
    await employeePage.locator('#nextPage').click();
    await employeePage.locator('#stage[data-sheet="2"]').waitFor();
    await reviewPage.locator('#liveState[data-state="Live"]').waitFor();
    await employeePage.locator('#liveState[data-state="Live"]').waitFor();
    const drawing = await reviewPage.locator('#overlay').boundingBox();
    await reviewPage.mouse.move(drawing.x + 70, drawing.y + 80);
    await employeePage.locator('#overlay .remote-cursor').first().waitFor();
    await employeePage.locator('#moreTools').click();
    await employeePage.getByRole('button', { name: 'Pin', exact: true }).waitFor();
    assert.equal(await employeePage.locator('#markupAvailability').isVisible(), false);
    await employeePage.locator('#moreTools').click();
    await reviewPage.locator('#viewport').press('a');
    assert.equal(await reviewPage.locator('#markupToolName').textContent(), 'Arrow');
  }

  if (await reviewPage.locator('#moreTools').count()) {
    await reviewPage.selectOption('#markupMode','separate');
    for (const [tool, x, y] of [['cloud', 60, 60], ['arrow', 170, 110]]) {
      const control = reviewPage.locator(`[data-tool="${tool}"]`);
      if (!await control.isVisible()) await reviewPage.locator('#moreTools').click();
      await reviewPage.locator(`[data-tool="${tool}"]`).click();
      const box = await reviewPage.locator('#overlay').boundingBox();
      await reviewPage.mouse.move(box.x + x, box.y + y);
      await reviewPage.mouse.down();
      await reviewPage.mouse.move(box.x + x + 60, box.y + y + 40, { steps: 4 });
      await reviewPage.mouse.up();
    }
    assert.equal(await reviewPage.locator('#overlay .draft-shape').count(), 2);
    await reviewPage.locator('#undo').click();
    assert.equal(await reviewPage.locator('#overlay .draft-shape').count(), 1);
    await reviewPage.locator('#redo').click();
    assert.equal(await reviewPage.locator('#overlay .draft-shape').count(), 2);
    if (await reviewPage.locator('[data-tool="erase"]').count()) {
      await reviewPage.locator('[data-tool="callout"]').click();
      const box = await reviewPage.locator('#overlay').boundingBox();
      await reviewPage.mouse.move(box.x + 80, box.y + 120);
      await reviewPage.mouse.down();
      await reviewPage.mouse.move(box.x + 180, box.y + 170);
      await reviewPage.mouse.up();
      await reviewPage.getByLabel('Instruction').fill('Callout draft');
      const note = reviewPage.locator('#overlay .draft-shape').last().getByText('Callout draft');
      await reviewPage.locator('[data-tool="erase"]').click();
      await note.click();
      assert.equal(await reviewPage.locator('#overlay .draft-shape').count(), 2);
      await reviewPage.locator('#undo').click();
      await note.waitFor();
      await reviewPage.locator('#redo').click();
      assert.equal(await reviewPage.locator('#overlay .draft-shape').count(), 2);
    }
    await reviewPage.locator('#cancelDraft').click();
    await reviewPage.locator('#cancelDraft').click();
    console.log('PASS independent Cloud and Arrow drafts, undo, redo and discard');
  }

  if (await reviewPage.locator('#tool').count()) await reviewPage.locator('#tool').selectOption('pin');
  else {
    await reviewPage.locator('#moreTools').click();
    await reviewPage.getByRole('button', { name: 'Pin', exact: true }).click();
  }
  await reviewPage.locator('#overlay').click({ position: { x: 65, y: 75 } });
  await reviewPage.getByLabel('Instruction').fill('Check the synthetic correction');
  await pickAssignee(reviewPage,'architect');
  const assignment = reviewPage.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith(`/api/documents/${doc}/issues`));
  await reviewPage.locator('#assignSubmit').click();
  const { id: issue } = await (await expectStatus(assignment, 200)).json();
  const exact = await (await expectStatus(employee.request.get(`/api/bootstrap?open=1&issue=${issue}`), 200)).json();
  assert.equal(exact.linked.page, 2);
  assert.equal(exact.workspace.revision, revision);
  if (native) assert(exact.workspace.manifest.native_pages.includes(2), 'Reopening should prefer the proven native renderer');
  const deniedLink = await (await expectStatus(observer.request.get(`/api/bootstrap?open=1&issue=${issue}`), 200)).json();
  assert.equal(deniedLink.workspace, undefined);
  if (expectLive) {
    const start = performance.now();
    await employeePage.locator(`#overlay [data-issue="${issue}"]`).waitFor({ timeout: 3000 });
    console.log(`PASS connected collaborators and pushed markup on sheet 2 in ${Math.round(performance.now() - start)} ms after assignment`);
  }
  const deepLink = `/?issue=${issue}`;
  await employeePage.goto(deepLink);
  await employeePage.locator('#stage[data-sheet="2"]').waitFor();
  if (complex || native) {
    await employeePage.locator('#stage[data-sheet="2"] canvas').first().waitFor();
    await employeePage.locator(`#overlay [data-issue="${issue}"]`).waitFor();
    assert.equal(employeePage.workers().some(worker => worker.url().includes('/pdfium/')), !native);
    console.log('PASS markup and exact employee deep link on the complex sheet');
  }
  await employeePage.getByRole('button', { name: 'Start work' }).click();
  await employeePage.getByRole('button', { name: 'Upload & submit', exact: true }).click();
  const corrected = fixture('MGL Corrected Drawing');
  await employeePage.locator('#pdf').setInputFiles(corrected);
  upload = employeePage.waitForResponse(response => response.url().includes('/api/upload?'));
  await employeePage.getByRole('button', { name: 'Upload & submit for approval' }).click();
  const { revision: correctedRevision } = await (await expectStatus(upload, 200)).json();
  await employeePage.getByRole('link', { name: 'Open corrected PDF' }).waitFor();
  await reviewPage.getByRole('button', { name: 'Approve', exact: true }).waitFor();
  const apiIssue = `/api/issues/${issue}`;
  const transition = `${apiIssue}/transition`;
  const headers = { 'X-MGL-Review': '1' };
  await expectStatus(employee.request.post(transition, { headers, data: { version: 2, target: 'approved' } }), 403);
  await expectStatus(reviewer.request.post(transition, { headers, data: { version: 1, target: 'approved' } }), 409);
  await expectStatus(observer.request.get(apiIssue), 404);
  await reviewPage.getByRole('button', { name: 'Compare correction' }).click();
  await reviewPage.getByText('Preview ready', { exact: true }).waitFor({ timeout: native ? 65000 : 15000 }).catch(async error => {
    throw Error(`Comparison preview status: ${await reviewPage.locator('#compareMessage').textContent()}`, { cause: error });
  });
  await reviewPage.locator('#compareDialog [data-close]').click();
  await reviewPage.getByRole('button', { name: 'Approve', exact: true }).click();
  await employeePage.locator('#detail [data-status="approved"]').or(employeePage.locator('#detail .meta', { hasText: /^approved/i })).waitFor();
  const issueState = await (await expectStatus(reviewer.request.get(apiIssue), 200)).json();
  assert.equal(issueState.evidence_revision, correctedRevision);
  assert.deepEqual(issueState.history.map(event => event.after), ['open', 'in_progress', 'pending_approval', 'approved']);
  assert.equal(issueState.status, 'approved');
  const inbox = await (await expectStatus(employee.request.get('/api/notifications'), 200)).json();
  assert(inbox.some(item => item.issue_id === issue && item.after === 'approved' && !item.seen));
  const attachment = await (await expectStatus(employee.request.post(`${apiIssue}/attachments?name=smoke.txt`, { headers, data: Buffer.from('Synthetic evidence') }), 200)).json();
  const attachmentURL = `${apiIssue}/attachments/${attachment.id}`;
  const evidence = await expectStatus(reviewer.request.get(attachmentURL), 200);
  assert.equal(await evidence.text(), 'Synthetic evidence');
  await expectStatus(observer.request.get(attachmentURL), 404);
  console.log(`PASS two-user assignment, update replay, compare, approval guard, notifications, audit and scoped attachment (${doc})`);
  if (await reviewPage.locator('#markupImage').count()) {
    const image = await reviewPage.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 24;
      const context = canvas.getContext('2d');
      context.fillStyle = '#ef8020';
      context.fillRect(0, 0, 24, 24);
      return canvas.toDataURL('image/png').split(',')[1];
    });
    await reviewPage.locator('#markupImage').setInputFiles({ name: 'fixture.png', mimeType: 'image/png', buffer: Buffer.from(image, 'base64') });
    await reviewPage.locator('[data-tool="image"][aria-pressed="true"]').waitFor();
    const box = await reviewPage.locator('#overlay').boundingBox();
    await reviewPage.mouse.move(box.x + 60, box.y + 60);
    await reviewPage.mouse.down();
    await reviewPage.mouse.move(box.x + 130, box.y + 130);
    await reviewPage.mouse.up();
    await reviewPage.locator('#overlay .draft-shape image[href^="blob:"]').waitFor();
    await reviewPage.getByLabel('Instruction').fill('Review photo');
    await pickAssignee(reviewPage,'architect');
    const assigned = reviewPage.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith(`/api/documents/${doc}/issues`));
    await reviewPage.locator('#assignSubmit').click();
    const photo = await (await expectStatus(assigned, 200)).json();
    assert.equal(photo.shape.kind, 'image');
    assert.equal(photo.attachments[0].id, photo.shape.image);
    const imageURL = `/api/issues/${photo.id}/attachments/${photo.shape.image}?inline`;
    const authorized = await expectStatus(employee.request.get(imageURL), 200);
    assert.equal(authorized.headers()['content-type'], 'image/jpeg');
    assert.equal(authorized.headers()['content-disposition'], 'inline');
    await expectStatus(observer.request.get(imageURL), 404);
    await expectStatus(anonymous.request.get(imageURL), 401);
    await employeePage.goto(`/?issue=${photo.id}`);
    await employeePage.locator(`#overlay [data-issue="${photo.id}"] image`).waitFor();
    console.log('PASS image draft, atomic assignment, exact employee link and scoped image bytes');
  }
  const expired = (await employee.cookies()).map(({ name, value }) => `${name}=${value}`).join('; ');
  if (await employeePage.locator('#accountMenu').count()) await employeePage.locator('#accountMenu').click();
  await employeePage.getByRole('button', { name: 'Sign out' }).click();
  await employeePage.getByRole('button', { name: 'Sign in' }).waitFor();
  await expectStatus(anonymous.request.get(originalURL, { headers: { Cookie: expired } }), 401);
  console.log('PASS sign-out revokes the session');
} finally {
  await browser.close();
}
