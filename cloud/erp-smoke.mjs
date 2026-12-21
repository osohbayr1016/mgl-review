import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const review = 'https://mgl-review.pages.dev';
const erp = 'https://mgl-design-system.pages.dev';
const companyAPI = 'https://mgl-progress-api.mglenc-design.workers.dev';
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined) });
const validChallenge = /^[a-f0-9]{64}$/;

try {
  const context = await browser.newContext({ baseURL: review });
  const site = context.request;
  const health = await site.get('/healthz');
  assert.equal(health.status(), 200);
  assert.deepEqual(await health.json(), { status: 'ok', database: 'd1', files: 'r2', auth: 'erp' });
  const config = await site.get('/api/auth/config');
  const { mode, pdfLimit } = await config.json();
  assert.equal(mode, 'erp');
  assert.equal(pdfLimit, 2 * 1024 ** 3);
  const renderer = await site.get('/static/browser-pdf.mjs');
  assert.equal(renderer.status(), 200);
  const rendererSource = await renderer.text();
  const version = rendererSource.match(/['"]\.\/pdfjs\/([0-9a-f]{20})\/render-limits\.mjs['"]/)?.[1];
  assert(version, 'Production PDF renderer must import the versioned canvas limits');
  const [limits, worker] = await Promise.all([
    site.get(`/static/pdfjs/${version}/render-limits.mjs`),
    site.get(`/static/pdfjs/${version}/pdf.worker.min.mjs`)
  ]);
  assert.equal(limits.status(), 200);
  assert.equal(worker.status(), 200);
  assert.match(await limits.text(), /class SoftwareCanvasFactory/);
  assert.match(await worker.text(), /render-limits\.mjs/);
  console.log('PASS versioned PDF worker and software canvas limits');
  const headers = { 'X-MGL-Review': '1' };
  assert.equal((await site.get('/api/bootstrap')).status(), 401);
  const document = '0'.repeat(32);
  assert.equal((await site.get(`/api/bootstrap?open=1&document=${document}`)).status(), 401);
  assert.match(await (await site.get(`/projects/${document}`)).text(), /id="catalog"/);
  assert.equal((await site.get('/api/notifications?details=1')).status(), 401);
  assert.equal((await site.post('/api/pdf-uploads', { headers, data: {} })).status(), 401);
  assert.equal((await site.post('/api/folders', { headers, data: {} })).status(), 401);
  assert.equal((await site.patch('/api/folders/'+document,{headers,data:{title:'Test',version:0}})).status(),401);
  assert.equal((await site.post('/api/documents/move', { headers, data: {} })).status(), 401);
  for (const kind of ['documents','folders']) {
    assert.equal((await site.delete('/api/'+kind+'/'+document,{headers,data:{version:0}})).status(),401);
  }
  assert.equal((await site.put('/api/issues/'+document+'/revit',{headers,data:{version:0,target:null}})).status(),401);
  assert.equal((await site.get('/api/revit/MglReviewBridge.zip')).status(),401);
  if(process.env.MGL_SMART_SYNC_RELEASE==='1'){
    assert.equal((await site.get('/api/revit/corrections')).status(),401);
    assert.match(await (await site.get('/static/revit-sync.mjs')).text(),/createSmartSync/);
    assert.match(await (await site.get('/static/revision-check.mjs')).text(),/matchSheet/);
    console.log('PASS Smart Sync viewer, revision checks and private correction feed');
  }
  const viewer = await (await site.get('/static/workspace.js')).text();
  if (process.env.MGL_COMMENT_CHANGES_RELEASE === '1') {
    assert.match(viewer,/Edit comment/);
    assert.match(viewer,/Delete comment/);
    assert.match(await (await site.get('/static/workspace.css')).text(),/\.comment-dialog/);
    const path='/api/issues/'+document+'/comments/'+document;
    assert.equal((await site.patch(path,{headers,data:{version:0,text:'test'}})).status(),401);
    assert.equal((await site.delete(path,{headers,data:{version:0}})).status(),401);
    console.log('PASS comment actions published and editing and deletion require authentication');
  }
  if (process.env.MGL_SCREENSHOT_RELEASE === '1') {
    assert.match(viewer,/Reply with Screenshot/);
    assert.match(await (await site.get('/static/reply-screenshot.mjs')).text(),/selectScreenshot/);
    assert.equal((await site.post('/api/issues/'+document+'/screenshots',{headers,data:{}})).status(),401);
    assert.equal((await site.get('/api/issues/'+document+'/attachments/'+document+'?inline')).status(),401);
    console.log('PASS screenshot viewer published, reply and inline image require authentication');
  }
  if (process.env.MGL_MENTIONS_RELEASE === '1') {
    assert.match(viewer,/mentionEditor/);
    assert.match(await (await site.get('/static/mentions.mjs')).text(),/resolveMentions/);
    assert.equal((await site.get('/api/documents/'+document+'/mentionable')).status(),401);
    assert.equal((await site.post('/api/issues/'+document+'/comments',{headers,data:{}})).status(),401);
    assert.equal((await site.post('/api/notifications/'+document+'%3Amention%3A'+document+'/read',{headers})).status(),401);
    console.log('PASS mention editor published and directory, comment and read receipt require authentication');
  }
  if (process.env.MGL_SHEET_REVIEWS_RELEASE === '1') {
    assert.match(viewer,/createSheetReviews/);
    const path = '/api/revisions/'+document+'/reviews';
    assert.equal((await site.get(path)).status(),401);
    assert.equal((await site.put(path,{headers,data:{}})).status(),401);
    assert.equal((await site.get('/api/reviewers')).status(),401);
    assert.match(await (await site.get('/static/sheet-reviews.mjs')).text(),/reviewDecision/);
    console.log('PASS sheet reviews and reviewer counts require authentication');
  }
  assert.match(viewer,/function confirmCatalogDeletion/);
  assert.match(viewer,/Open in Revit/);
  console.log('PASS owner deletion and Revit routes require authentication, viewer controls published');
  // Free-tier release: sheets are prepared in the member's browser.
  assert.match(rendererSource, /export function openPreparation/);
  assert.match(await (await site.get('/static/sheet-publish.mjs')).text(), /export async function publishSheets/);
  assert.doesNotMatch(rendererSource, /renderNative/);
  assert.equal((await site.fetch(`/api/revisions/${'0'.repeat(32)}/prepared/1`, { method: 'PUT', headers,
    data: Buffer.alloc(8) })).status(), 401);
  assert.match(await (await site.get('/static/pdf-cache.mjs')).text(), /export async function clearPDFCache/);
  console.log('PASS browser preparation route requires a Review session, local PDF cache published');
  if (process.env.MGL_PREPARED_RELEASE === '1') {
    const asset = `/api/revisions/${'0'.repeat(32)}/prepared/1/fit.png`;
    assert.equal((await site.get(asset)).status(), 401);
    assert.equal((await site.head(asset)).status(), 401);
    assert.match(await (await site.get('/static/workspace.js')).text(), /function showPreparedSheet/);
    if (process.env.MGL_PREPARATION_GATE_RELEASE === '1') {
      assert.match(await (await site.get('/')).text(), /id="drawingPreparation"/);
      assert.match(await (await site.get('/static/workspace.js')).text(), /function waitForPreparedRevision/);
    }
    console.log('PASS prepared sheet GET and HEAD require a Review session');
  }
  assert.equal((await site.post('/api/login', { headers, data: { id: 'reviewer', token: '0'.repeat(64) } })).status(), 404);
  assert.equal((await site.post('/api/auth/erp/callback', { headers, data: { code: '0'.repeat(64) } })).status(), 401);
  const start = await site.get('/api/auth/erp/start', { maxRedirects: 0 });
  assert.equal(start.status(), 303);
  assert.match(start.headers()['set-cookie'], /Secure; HttpOnly; SameSite=Lax/);
  const location = new URL(start.headers().location);
  assert.equal(location.origin, erp);
  assert.equal(location.pathname, '/review/connect');
  const challenge = location.searchParams.get('challenge');
  assert.match(challenge, validChallenge);
  assert.equal((await site.post('/api/auth/erp/callback', { headers, data: { code: '0'.repeat(64) } })).status(), 401);
  const authorize = await site.post(`${companyAPI}/api/auth/review/authorize`, { headers: { Origin: erp }, data: { challenge } });
  assert.equal(authorize.status(), 401);
  console.log('PASS production D1/R2 and private ERP binding, disabled pilot login, unauthorized ERP grant and invalid handoff');

  const page = await context.newPage();
  await page.goto('/');
  const login = page.getByRole('main');
  const loginLink = login.getByRole('link', { name: 'Login with System', exact: true });
  await loginLink.waitFor();
  const product = 'MGL Review Studio';
  assert.equal(await page.title(), product + ' | PDF Drawing Review');
  for (const selector of ['[name=application-name]', '[property="og:site_name"]']) {
    assert.equal(await page.locator('meta' + selector).getAttribute('content'), product);
  }
  for (const selector of ['[property="og:title"]', '[name="twitter:title"]']) {
    assert.equal(await page.locator('meta' + selector).getAttribute('content'), await page.title());
  }
  assert.equal(await page.locator('meta[name=robots]').getAttribute('content'), 'noindex, nofollow');
  assert.equal(await page.locator('meta[property="og:url"]').getAttribute('content'), review + '/');
  assert.equal(await login.locator('.brand-mark use').evaluate(mark => mark.getBBox().width), 64);
  for (const [path, type] of [['/favicon.ico', /image\/(x-icon|vnd.microsoft.icon)/],
    ['/static/mgl-review.svg', /image\/svg\+xml/], ['/static/apple-touch-icon.png', /image\/png/],
    ['/static/review-preview.png', /image\/png/]]) {
    const asset = await site.get(path);
    assert.equal(asset.status(), 200, path);
    assert.match(asset.headers()['content-type'], type, path);
  }
  console.log('PASS sign-in logo, private workspace metadata and public brand assets');
  assert.equal(await login.getByRole('heading', { name: product, exact: true }).isVisible(), true);
  assert.equal(await login.getByText('Sign in with your MGL ERP account.').isVisible(), true);
  assert.equal(await login.locator('svg:visible').count(), 1);
  assert.equal(await login.locator('a[href]:visible, button:visible, input:visible').count(), 1);
  assert.equal(await loginLink.getAttribute('href'), '/api/auth/erp/start');
  await loginLink.click();
  await page.waitForURL(`${erp}/login`, { timeout: 30000 });
  await page.locator('input[type=password]').waitFor({ timeout: 15000 });
  await page.getByRole('heading', { name: product, exact: true }).waitFor();

  const mobile = await browser.newContext({ baseURL: review, viewport: { width: 390, height: 840 }, isMobile: true, hasTouch: true });
  const mobilePage = await mobile.newPage();
  const issue = '1'.repeat(32);
  await mobilePage.goto(`/?issue=${issue}`);
  const mobileLogin = mobilePage.getByRole('main');
  const mobileLink = mobileLogin.getByRole('link', { name: 'Login with System', exact: true });
  await mobileLink.waitFor();
  assert.equal(await mobileLogin.getByRole('heading', { name: product, exact: true }).isVisible(), true);
  assert.equal(await mobileLogin.locator('svg:visible').count(), 1);
  assert.equal(await mobileLogin.locator('a[href]:visible, button:visible, input:visible').count(), 1);
  assert.equal(await mobileLink.getAttribute('href'), `/api/auth/erp/start?issue=${issue}`);
  assert((await mobileLink.boundingBox()).height >= 44);
  const handoff = mobilePage.waitForResponse(response => new URL(response.url()).pathname === '/api/auth/erp/start');
  await mobilePage.keyboard.press('Tab');
  assert.equal(await mobileLink.evaluate(link => link === document.activeElement), true);
  await mobilePage.keyboard.press('Enter');
  const startResponse = await handoff;
  assert.equal(startResponse.status(), 303);
  assert.match((await startResponse.headerValue('set-cookie')) ?? '', new RegExp(`\\.${issue};`));
  await mobilePage.waitForURL(`${erp}/login`, { timeout: 30000 });
  await mobilePage.getByRole('heading', { name: product, exact: true }).waitFor();
  await mobile.close();
  console.log('PASS single-action Review sign-in on desktop and mobile, keyboard navigation, and drawing link handoff into ERP');

  await page.goto(`/projects/${document}`);
  await loginLink.waitFor();
  assert.equal(await loginLink.getAttribute('href'), `/api/auth/erp/start?document=${document}`);
  const projectStart = await site.get(`/api/auth/erp/start?document=${document}`, { maxRedirects: 0 });
  assert.equal(projectStart.status(), 303);
  assert.match(projectStart.headers()['set-cookie'], new RegExp(`\\.\\.${document};`));
  assert.deepEqual([...new URL(projectStart.headers().location).searchParams.keys()], ['challenge']);
  console.log('PASS project deep-link shell, authenticated bootstrap and ERP return target');
  const folder = 'f'.repeat(32);
  await page.goto('/folders/' + folder);
  await loginLink.waitFor();
  assert.equal(await loginLink.getAttribute('href'), '/api/auth/erp/start?folder=' + folder);
  const folderStart = await site.get('/api/auth/erp/start?folder=' + folder, { maxRedirects: 0 });
  assert.equal(folderStart.status(), 303);
  assert.match(folderStart.headers()['set-cookie'], new RegExp(`\\.\\.f-${folder};`));
  assert.deepEqual([...new URL(folderStart.headers().location).searchParams.keys()], ['challenge']);
  console.log('PASS folder deep-link shell, protected creation and ERP return target');
  const project = '1';
  const embedded = await site.get('/embed/' + project);
  assert.equal(embedded.status(), 200);
  assert.equal(embedded.headers()['cross-origin-embedder-policy'], 'credentialless');
  assert.equal(embedded.headers()['x-frame-options'], undefined);
  assert.match(embedded.headers()['content-security-policy'], /frame-ancestors https:\/\/mgl-design-system\.pages\.dev;/);
  const embeddedWorker = await site.get(`/static/pdfjs/${version}/pdf.worker.min.mjs?embed=1`);
  assert.equal(embeddedWorker.status(), 200);
  assert.equal(embeddedWorker.headers()['cross-origin-embedder-policy'], 'credentialless');
  const fullProject = await site.get('/erp-projects/' + project);
  assert.equal(fullProject.status(), 200);
  assert.equal(fullProject.headers()['x-frame-options'], 'DENY');
  await page.goto('/erp-projects/' + project);
  await loginLink.waitFor();
  assert.equal(await loginLink.getAttribute('href'), '/api/auth/erp/start?project=' + project);
  assert.equal((await site.post('/api/auth/erp/embed', { headers:{ ...headers, Origin:review }, data:{} })).status(), 400);
  console.log('PASS scoped ERP iframe, standalone project and protected handoff');
} finally {
  await browser.close();
}
