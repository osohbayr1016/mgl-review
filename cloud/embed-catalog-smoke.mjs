// The ERP project tab in a real cross-origin frame: sign-in handshake, columns, menu, rename, move, share.
// Runs the Worker module on a local SQLite copy of the schema. No production request leaves the browser.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { extname, resolve, sep } from 'node:path';
import { chromium } from 'playwright';
import { digest } from './http.mjs';
import worker from './worker.mjs';

const root = resolve(process.argv[2] || 'dist'), shots = process.argv[3];
const review = 'https://mgl-review.pages.dev', erp = 'https://mgl-design-system.pages.dev';
const sqlite = new DatabaseSync(':memory:');
for (const name of readdirSync('migrations').sort()) sqlite.exec(readFileSync('migrations/' + name, 'utf8'));
const prepare = sql => {
  const statement = sqlite.prepare(sql);
  const bound = (...params) => ({ bind:(...values) => bound(...values),
    first:async column => { const row = statement.get(...params); return (column ? row?.[column] : row) ?? null; },
    all:async () => ({ success:true, results:statement.all(...params) }),
    run:async () => ({ meta:statement.run(...params) }) });
  return bound();
};
const db = { prepare, batch:statements => Promise.all(statements.map(statement => statement.all())) };
const people = [{ id:'mgl:5', name:'Бат Болд', role:'reviewer', pending:false }, { id:'mgl:6', name:'Сараа Дорж', role:'reviewer', pending:false },
  { id:'mgl:7', name:'Тэмүүлэн Ган', role:'employee', pending:false }];
let user = people[0];
const sessions = new Map(), codes = new Map();
const env = { DB:{ withSession:() => db }, FILES:{ list:async () => ({ objects:[] }), get:async () => ({ body:'%PDF-1.4 smoke', httpEtag:'"smoke"' }) }, PRODUCTION_HOST:new URL(review).hostname, AUTH_MODE:'erp',
  ERP_AUTH:{ health:async () => true, revoke:async () => {}, deliverNotice:async () => 'accepted',
    exchange:async (code, proof, session) => {
      if (codes.get(code) !== proof) return { status:401 };
      codes.delete(code);
      sessions.set(session, user);
      return { status:200, user, expires:Math.floor(Date.now() / 1000) + 1000 };
    },
    inspect:async session => sessions.has(session) ? { status:200, user:sessions.get(session), employees:people,
      projects:[{ id:'mgl:9', name:'MGL-000001 Жишиг төсөл', pending:false }] } : { status:401 } } };

const id = (kind, number) => kind + String(number).padStart(31, '0');
const [early, late, library] = ['a', 'b', 'c'].map(kind => id(kind, 0));
for (const person of people) prepare("INSERT INTO accounts VALUES(?,?,?,?,0)").bind(person.id, person.name, person.role, 'erp:' + person.id).run();
for (const [folder, title, owner, day] of [[early, '261228 ЖИШИГ', 'mgl:5', 27], [late, '261229 ЖИШИГ', 'mgl:5', 28], [library, 'ЖИШИГ', 'mgl:6', 20]]) {
  await prepare("INSERT INTO review_folders VALUES(?,?,?,'mgl:9',?)").bind(folder, title, owner, `2026-12-${day}T02:00:00.000Z`).run();
}
function pdf(number, title, folder, owner, bytes, day) {
  const doc = id('d', number), revision = id('e', number), created = `2026-12-${day}T06:30:00.000Z`;
  sqlite.prepare('INSERT INTO documents VALUES(?,?,?)').run(doc, title, owner);
  sqlite.prepare("INSERT INTO document_projects VALUES(?,'mgl:9')").run(doc);
  for (const person of people) sqlite.prepare('INSERT INTO members VALUES(?,?)').run(doc, person.id);
  sqlite.prepare('INSERT INTO assets VALUES(?,?,?,1,?)').run(revision, owner, bytes, created);
  sqlite.prepare("INSERT INTO revisions VALUES(?,?,?,?,'hash',12,?)").run(revision, doc, owner, revision, created);
  if (folder) sqlite.prepare('INSERT INTO folder_documents VALUES(?,?,?)').run(doc, folder, id('f', number));
}
pdf(1, 'Жишиг - Хавтас', early, 'mgl:5', 4823450, 28);
['БА - Ерөнхий төлөвлөгөө', 'БА - Давхрын план', 'ББ - Суурь', 'ХАС - Халаалт', 'УС - Ус хангамж', 'ЦТ - Гэрэлтүүлэг']
  .forEach((title, index) => pdf(10 + index, title, late, index % 2 ? 'mgl:6' : 'mgl:5', 900000 * (index + 1) ** 2, 24 + index % 5));
for (let number = 0; number < 17; number++) pdf(30 + number, 'ЖИШИГ хуудас ' + (number + 1), library, 'mgl:6', 2100000 + number * 9000, 20);

const browser = await chromium.launch({ channel:process.env.PLAYWRIGHT_BROWSER_CHANNEL || 'msedge',
  env:{ LC_ALL:'C.UTF-8', ...process.env } });
const errors = [], denied = [];
const types = { '.mjs':'text/javascript', '.js':'text/javascript', '.html':'text/html', '.css':'text/css', '.svg':'image/svg+xml' };
async function open(person) {
  user = person;
  const context = await browser.newContext({ viewport:{ width:1380, height:900 }, serviceWorkers:'block', locale:'en-US', timezoneId:'Asia/Ulaanbaatar' });
  await context.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin === erp) return route.fulfill({ contentType:'text/html', body:`<!doctype html><title>ERP</title>
      <style>body{margin:0;padding:20px;background:#454548}iframe{display:block;width:100%;height:75dvh;min-height:32rem;border:0;border-radius:8px}</style>
      <iframe src="${review}/embed/9"></iframe><script>addEventListener('message',event=>{
        if(event.origin!=='${review}'||event.data?.type!=='mgl-review:authorize')return;
        const code=event.data.challenge.split('').reverse().join('');authorize(event.data.challenge,code).then(()=>
          event.source.postMessage({type:'mgl-review:authorization',challenge:event.data.challenge,code},'${review}'));
      });</script>` });
    if (url.origin !== review) return route.abort();
    if (url.pathname.startsWith('/api/')) {
      const headers = Object.fromEntries(Object.entries(await request.allHeaders()).filter(([name]) =>
        ['authorization', 'content-type', 'cookie', 'x-mgl-review'].includes(name)));
      const response = await worker.fetch(new Request(url, { method:request.method(), headers:{ ...headers, Origin:review }, body:request.postDataBuffer() }),
        env, { waitUntil:promise => promise.catch(() => {}) });
      if (!response.ok) denied.push(request.method() + ' ' + url.pathname + ' ' + response.status);
      return route.fulfill({ status:response.status, headers:Object.fromEntries(response.headers), body:Buffer.from(await response.arrayBuffer()) });
    }
    const file = resolve(root, url.pathname.startsWith('/static/') ? '.' + url.pathname : 'index.html');
    if (!file.startsWith(root + sep)) return route.abort();
    return route.fulfill({ body:readFileSync(file), contentType:types[extname(file)] || 'application/octet-stream' });
  });
  await context.exposeFunction('authorize', (challenge, code) => { codes.set(code, challenge); });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => errors.push(error.stack));
  await page.goto(erp);
  const frame = page.frameLocator('iframe');
  await frame.locator('#catalogList a').first().waitFor();
  return { context, page, frame, shot:name => shots ? page.screenshot({ path:`${shots}/${name}.png` }) : null };
}
const columns = frame => frame.locator('#catalogList > li').evaluateAll(rows => rows.map(row =>
  [...row.querySelectorAll('strong,.catalog-meta > span')].map(cell => cell.textContent)));
const names = async frame => (await columns(frame)).map(([name]) => name);

try {
  const { context, page, frame, shot } = await open(people[0]);
  const row = title => frame.locator('#catalogList > li').filter({ has:frame.getByText(title, { exact:true }) });
  const item = name => frame.getByRole('menuitem', { name });
  const dialog = name => frame.locator(`#${name}[open]`);
  assert.deepEqual(await columns(frame), [['261228 ЖИШИГ', 'Бат Болд', '2026-12-28', '—'], ['261229 ЖИШИГ', 'Бат Болд', '2026-12-28', '—'],
    ['ЖИШИГ', 'Сараа Дорж', '2026-12-20', '—']]);
  await shot('1-folders');
  await frame.getByRole('button', { name:/^Sort by date/ }).click();
  assert.equal((await names(frame)).at(-1), 'ЖИШИГ');
  await frame.getByRole('button', { name:/^Sort by date/ }).click();
  assert.equal((await names(frame))[0], 'ЖИШИГ');
  await frame.getByRole('button', { name:/^Sort by name/ }).click();
  console.log('PASS embedded names, dates and sorting');

  await row('261228 ЖИШИГ').click({ button:'right' });
  assert.deepEqual(await frame.getByRole('menuitem').allTextContents(), ['Open', 'Rename', 'Share', 'Details']);
  await shot('2-folder-menu');
  await item('Rename').click();
  assert.equal(await frame.locator('#folderName').inputValue(), '261228 ЖИШИГ');
  await shot('3-rename');
  await frame.locator('#folderName').fill('261228 ЖИШИГ илгээсэн');
  await frame.locator('#folderName').press('Enter');
  await row('261228 ЖИШИГ илгээсэн').waitFor();
  assert.equal(await frame.locator('.catalog-more:focus').getAttribute('aria-label'), 'Actions for 261228 ЖИШИГ илгээсэн');
  await row('ЖИШИГ').click({ button:'right' });
  assert.equal(await item('Rename').getAttribute('aria-disabled'), 'true');
  assert.match(await item('Rename').textContent(), /Only Сараа Дорж can rename this/);
  await item('Rename').click({ force:true });
  assert.equal(await dialog('folderDialog').count(), 0);
  await page.keyboard.press('Escape');
  assert.equal(await frame.getByRole('menu').count(), 0);
  console.log('PASS right-click folder rename, focus return and owner-only explanation');

  await row('261229 ЖИШИГ').locator('a').click();
  await frame.getByRole('heading', { name:'261229 ЖИШИГ', exact:true }).waitFor();
  await row('ББ - Суурь').waitFor();
  await shot('4-files');
  await row('ББ - Суурь').click({ button:'right' });
  assert.deepEqual(await frame.getByRole('menuitem').allTextContents(), ['Open', 'Download', 'Rename', 'Move to…', 'Share', 'Details']);
  assert.equal(await item('Download').getAttribute('href'), '/projects/' + id('d', 12) + '?download=1');
  await shot('5-file-menu');
  await item('Move to…').click();
  assert.deepEqual(await frame.locator('#moveChoices label').allTextContents(), ['Main list', '261228 ЖИШИГ илгээсэн']);
  assert.equal(await frame.locator('#moveSubmit').isDisabled(), true);
  await frame.locator('#moveChoices label').last().click();
  await shot('6-move');
  await frame.locator('#moveSubmit').click();
  await row('ББ - Суурь').waitFor({ state:'detached' });
  assert.equal((await names(frame)).length, 5);
  await frame.getByLabel('Select УС - Ус хангамж').check();
  await frame.getByLabel('Select ХАС - Халаалт').check();
  assert.equal(await frame.locator('#catalogSelected').textContent(), '2 selected');
  await row('ХАС - Халаалт').click({ button:'right' });
  assert.deepEqual(await frame.getByRole('menuitem').allTextContents(), ['Move 2 PDFs…']);
  await page.keyboard.press('Escape');
  await shot('7-selected');
  await frame.locator('#catalogMoveSubmit').click();
  await frame.locator('#moveChoices label').first().click();
  await frame.locator('#moveSubmit').click();
  await row('ХАС - Халаалт').waitFor({ state:'detached' });
  await row('БА - Ерөнхий төлөвлөгөө').locator('.catalog-more').click();
  await item('Rename').click();
  await frame.locator('#folderName').fill('БА - ЕТ.pdf');
  await frame.locator('#folderSubmit').click();
  await row('БА - ЕТ').waitFor();
  await row('БА - Давхрын план').locator('.catalog-more').click();
  assert.match(await item('Rename').textContent(), /Only Сараа Дорж/);
  await item('Details').click();
  assert.match(await frame.locator('#detailsList').textContent(), /Uploaded byСараа ДоржDate2026-12-25 14:30Size3\.4 MBSheets12VersionV1Location261229 ЖИШИГ/);
  await shot('8-details');
  await frame.locator('#detailsDialog [data-close]').click();
  console.log('PASS move one and many PDFs, PDF rename and details');

  await row('БА - ЕТ').click({ button:'right' });
  await item('Share').click();
  assert.equal(await frame.locator('#shareLink').inputValue(), review + '/projects/' + id('d', 10));
  await frame.getByRole('button', { name:'Copy link' }).click();
  await frame.getByText('Link copied', { exact:true }).waitFor();
  await shot('9-share');
  await frame.locator('#shareDialog [data-close]').click();
  await frame.locator('#catalogSearch').fill('');
  await frame.locator('#catalogSearch').press('ControlOrMeta+v');
  assert.equal(await frame.locator('#catalogSearch').inputValue(), review + '/projects/' + id('d', 10));
  await frame.locator('#catalogSearch').fill('');
  console.log('PASS copied link in the cross-origin frame');

  await frame.locator('#renameFolder').click();
  await frame.locator('#folderName').fill('261229 ЖИШИГ v2');
  await frame.locator('#folderSubmit').click();
  await frame.getByRole('heading', { name:'261229 ЖИШИГ v2', exact:true }).waitFor();
  await frame.getByLabel('Select БА - ЕТ').waitFor();
  await row('БА - ЕТ').locator('a').dragTo(frame.locator('#folderHome'));
  await row('БА - ЕТ').waitFor({ state:'detached' });
  await frame.locator('#folderHome').click();
  await row('БА - ЕТ').waitFor();
  await row('БА - ЕТ').locator('a').dragTo(row('261229 ЖИШИГ v2').locator('a'));
  await row('БА - ЕТ').waitFor({ state:'detached' });
  await frame.locator('#newFolder').click();
  await frame.locator('#embedForms #folderDialog[open]').waitFor();
  await row('261229 ЖИШИГ v2').click({ button:'right' });
  await item('Rename').click();
  assert.equal(await frame.locator('#folderName').inputValue(), '261229 ЖИШИГ v2');
  assert.equal(await frame.locator('body > #folderDialog[open]').count(), 1);
  await frame.locator('#folderDialog [data-close]').click();
  console.log('PASS rename inside a folder, drag both ways, New folder and Rename share one form');

  // The new tab has the member's own Review session. The frame never sends its cookie.
  const token = '4'.repeat(64), hash = await digest(token);
  sessions.set(hash, people[0]);
  sqlite.prepare("INSERT INTO sessions VALUES(?,'mgl:5',9999999999,1)").run(hash);
  await context.addCookies([{ name:'__Host-mgl_review', value:token, url:review, secure:true, httpOnly:true, sameSite:'Strict' }]);
  await row('УС - Ус хангамж').click({ button:'right' });
  const opened = context.waitForEvent('page');
  await item('Download').click();
  const tab = await opened;
  const saved = await tab.waitForEvent('download');
  assert.equal(saved.suggestedFilename(), 'УС - Ус хангамж.pdf');
  assert.equal(new URL(tab.url()).search, '');
  await tab.close();
  console.log('PASS Download opens the full workspace and saves the PDF under its name');

  await page.setViewportSize({ width:430, height:860 });
  assert(await frame.locator('#catalog').evaluate(node => node.scrollWidth <= node.clientWidth));
  await row('ХАС - Халаалт').locator('.catalog-more').click();
  const bounds = await frame.getByRole('menu').evaluate(node => { const box = node.getBoundingClientRect(); return box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight; });
  assert(bounds);
  await shot('10-narrow');

  const staff = await open(people[2]);
  assert.equal(await staff.frame.locator('.catalog-check').count(), 0);
  await staff.frame.locator('#catalogList > li').first().click({ button:'right' });
  assert.deepEqual(await staff.frame.getByRole('menuitem').allTextContents(), ['Open', 'Share', 'Details']);
  assert.deepEqual(errors, []);
  assert.deepEqual(denied, []);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM catalog_moves').get().n, 5);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM document_renames').get().n, 1);
  console.log('PASS narrow layout, staff menu, no page errors or refused requests');
} finally { await browser.close(); }
