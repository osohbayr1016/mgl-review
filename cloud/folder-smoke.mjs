import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { pickAssignee } from './assignee-picker-test.mjs';

const baseURL = process.env.MGL_FOLDER_SMOKE_URL;
assert(baseURL && ['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname), 'Use a loopback Pages server');
const { accounts } = JSON.parse(await readFile(new URL('.wrangler/accounts.local.json', import.meta.url)));
const headers = { 'X-MGL-Review': '1' };
const suffix = randomUUID().slice(0, 8);
const title = 'Drawing issue ' + suffix;
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jpX8AAAAASUVORK5CYII=', 'base64');

function pdf(large = false) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 800 400] /Contents 4 0 R >>',
    '<< /Length 0 >>\nstream\nendstream'
  ];
  let body = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = body.length;
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const padding = large ? Buffer.alloc(26 * 1024 ** 2, 32) : Buffer.alloc(0);
  const xref = Buffer.from(`xref\n0 5\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${body.length + padding.length}\n%%EOF\n`);
  return Buffer.concat([Buffer.from(body), padding, xref]);
}

const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  async function signIn(id) {
    const context = await browser.newContext({ baseURL, ignoreHTTPSErrors: true, viewport: { width: 1380, height: 900 } });
    const { token } = accounts.find(account => account.id === id);
    const response = await context.request.post('/api/login', { headers, data: { id, token } });
    assert.equal(response.status(), 200, 'Loopback login must succeed');
    return context;
  }
  const [reviewer, architect, observer] = await Promise.all(['reviewer','architect','observer'].map(signIn));
  const page = await reviewer.newPage();
  page.setDefaultTimeout(45000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.stack));
  await page.goto('/');
  await page.getByRole('button', { name: 'New folder' }).click();
  await page.getByRole('textbox', { name: 'Folder name' }).fill(title);
  await page.getByRole('button', { name: 'Create folder' }).click();
  await page.waitForURL(/\/folders\/[a-f0-9]{32}$/);
  const folderPath = new URL(page.url()).pathname, folder = folderPath.split('/').at(-1);
  await page.getByRole('heading', { name: title, exact: true }).waitFor();
  await page.getByText('No PDFs are available yet.').waitFor();
  assert.equal((await (await observer.request.get('/api/bootstrap')).json()).folders.some(item => item.id === folder), false);

  let lostResponse = false, multipartStarts = 0, transientFailures = 0, interruptedParts = 0;
  page.on('request', request => { if (new URL(request.url()).pathname === '/api/pdf-uploads') multipartStarts++; });
  await page.route('**/api/pdf-uploads/*/parts/2', route => interruptedParts++ < 4 ? route.abort() : route.continue());
  await page.route('**/api/upload?*', async route => {
    const name = new URL(route.request().url()).searchParams.get('title');
    if (name === 'Sheet 02' && transientFailures++ < 2) {
      return route.fulfill({ status:503, json:{ detail:'Synthetic temporary failure' } });
    }
    if (lostResponse) return route.continue();
    const response = await route.fetch();
    assert.equal(response.status(), 200, 'The original upload should commit');
    lostResponse = true;
    await route.fulfill({ status:503, json:{ detail:'Synthetic response loss' } });
  });
  const files = Array.from({ length:10 }, (_, index) => ({
    name:`Sheet ${String(index + 1).padStart(2,'0')}.pdf`, mimeType:'application/pdf', buffer:pdf(index === 9)
  }));
  const dialog = page.getByRole('dialog', { name: 'Upload PDFs' });
  await dialog.waitFor();
  assert.equal(await dialog.getByRole('checkbox').count(), 0);
  await dialog.getByLabel('Select PDF files').setInputFiles(files);
  await dialog.getByRole('button', { name: 'Upload PDFs' }).click();
  await dialog.getByText('10 of 10 PDFs uploaded.', { exact:true }).waitFor();
  assert.equal(await dialog.locator('progress').getAttribute('value'), '10');
  assert(transientFailures >= 3);
  await dialog.getByRole('button', { name: 'Done' }).click();
  await dialog.waitFor({ state:'hidden' });
  await page.getByText('10 PDFs', { exact:true }).waitFor();
  assert(multipartStarts >= 2 && interruptedParts >= 5);
  assert.equal(await page.locator('#catalogList a').count(), 10);
  const snapshot = await (await architect.request.get('/api/bootstrap')).json();
  assert.equal(snapshot.folders.some(item => item.id === folder), true);
  assert.equal(snapshot.documents.filter(item => item.folder_id === folder).length, 10);
  const secondEmployee = await observer.newPage();
  await secondEmployee.goto(folderPath);
  await secondEmployee.getByRole('heading', { name:title, exact:true }).waitFor();
  await secondEmployee.getByRole('link', { name:'Sheet 01', exact:true }).waitFor();
  const anonymous = await browser.newContext({ baseURL, ignoreHTTPSErrors: true });
  assert.equal((await anonymous.request.get('/api/documents')).status(), 401);
  await anonymous.close();
  console.log('PASS name-only folder and automatic upload dialog, 10 PDFs shared to both active accounts, interrupted upload recovery and no duplicates');

  // The local Pages environment uses D1 and R2 directly. Supply the preview
  // image in the browser to exercise the workspace without a native container.
  await reviewer.route('**/api/bootstrap?*', async route => {
    const response = await route.fetch();
    const data = await response.json();
    if (data.workspace) Object.assign(data.workspace.manifest, {
      preparation_state:'ready', prepared_pages:[[1,800,400,1]]
    });
    await route.fulfill({ response, json:data });
  });
  await reviewer.route('**/api/revisions/*/prepared/**', route => route.fulfill({ contentType:'image/png', body:png }));
  const drawing = snapshot.documents.find(item => item.folder_id === folder && item.title === 'Sheet 01');
  await page.getByRole('link', { name: 'Sheet 01', exact:true }).click();
  await page.waitForURL('/projects/' + drawing.id);
  await page.getByRole('button', { name: 'Arrow', exact:true }).click();
  const paper = await page.locator('#paper').boundingBox();
  const x = paper.x + paper.width * 0.32, y = paper.y + paper.height * 0.32;
  await page.mouse.move(x,y);
  await page.mouse.down();
  await page.mouse.move(x + 60,y + 40,{ steps:5 });
  await page.mouse.up();
  await page.locator('#instruction').fill('Check structural detail');
  await pickAssignee(page,'architect');
  const pendingAssignment = page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith('/issues'));
  await page.locator('#assignSubmit').click();
  assert.equal((await pendingAssignment).status(), 200);
  const issues = await (await architect.request.get('/api/documents/' + drawing.id + '/issues')).json();
  assert.equal(issues[0].instruction, 'Check structural detail');
  await page.getByRole('link', { name: 'Back to folder' }).click();
  await page.getByRole('heading', { name:title, exact:true }).waitFor();
  assert.equal(await page.locator('#catalogList a').count(), 10);
  await page.locator('#folderHome').click();
  await page.locator(`#catalogList a[href="${folderPath}"]`).waitFor();
  assert.equal(await page.getByRole('link', { name:'Sheet 01', exact:true }).count(), 0);
  await page.getByRole('button', { name:'Upload PDFs',exact:true }).click();
  let lostProjectResponse = false;
  await page.route('**/api/upload?*', async route => {
    if (lostProjectResponse) return route.continue();
    const response = await route.fetch();
    assert.equal(response.status(),200);
    lostProjectResponse = true;
    await route.fulfill({status:503,json:{detail:'Synthetic lost project response'}});
  });
  const projectDocs = Array.from({length:10}, (_,index)=>({
    name:`Ungrouped ${suffix} ${index + 1}.pdf`,mimeType:'application/pdf',
    buffer:index===9?Buffer.from('not a PDF'):pdf()
  }));
  await dialog.getByLabel('Select PDF files').setInputFiles(projectDocs);
  await dialog.getByRole('button',{name:'Upload PDFs',exact:true}).click();
  await dialog.getByText('9 of 10 PDFs uploaded. Check the files marked below.',{exact:true}).waitFor();
  assert.equal(await dialog.getByRole('button',{name:'Done',exact:true}).count(),0);
  await dialog.getByLabel('Replace '+projectDocs[9].name,{exact:true})
    .setInputFiles({...projectDocs[9],buffer:pdf()});
  await dialog.getByText('10 of 10 PDFs uploaded.',{exact:true}).waitFor();
  await dialog.getByRole('button',{name:'Done',exact:true}).click();
  const documents = await (await reviewer.request.get('/api/documents')).json();
  const ungrouped = documents.filter(item=>item.title.startsWith('Ungrouped '+suffix));
  assert.equal(ungrouped.length,10);
  assert(ungrouped.every(item=>!item.folder_id));
  assert.equal(new Set(ungrouped.map(item=>item.id)).size,10);
  assert.deepEqual(errors, []);
  console.log('PASS markup in folder and 10 ungrouped PDFs including lost response recovery and automatic continuation after replacement');
} finally {
  await browser.close();
}
