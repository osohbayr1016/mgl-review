import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, readFile, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import path from 'node:path';

const [review, source, python, fixture = path.join(source, 'fixtures', 'demo-before.pdf')] = process.argv.slice(2);
const {chromium} = createRequire(path.join(review, 'cloud', 'package.json'))('playwright');
const folder = await mkdtemp(path.join(tmpdir(), 'mgl-review-sprint03-smoke-'));
const accounts = path.join(folder, 'accounts.json');
const token = 'browser-synthetic-local-fixture';
await writeFile(accounts, JSON.stringify({fixture: {role: 'reviewer', token}}));
const main = [
  'import sys, threading, time, uvicorn',
  'from pathlib import Path',
  'server = uvicorn.Server(uvicorn.Config("review.app:factory", factory=True, host="127.0.0.1", port=0))',
  'def stop():',
  '    marker = Path(sys.argv[1], "stop")',
  '    while not marker.exists():',
  '        time.sleep(0.1)',
  '    server.should_exit = True',
  'threading.Thread(target=stop, daemon=True).start()',
  'server.run()',
].join('\n');
const server = spawn(python, ['-B', '-c', main, folder], {
  cwd: source, windowsHide: true,
  env: Object.assign({}, process.env, {
    MGL_ERP_BRIDGE_URL: '',
    MGL_REVIEW_ACCOUNTS: accounts,
    MGL_REVIEW_DATA: path.join(folder, 'data'),
    PYTHONDONTWRITEBYTECODE: '1',
  }),
});
const output = [];
server.stdout.on('data', chunk => output.push(String(chunk)));
let browser, result;
try {
  const base = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Loopback Uvicorn did not start')), 12_000);
    server.stderr.on('data', chunk => {
      output.push(String(chunk));
      const match = output.join('').match(/Uvicorn running on (http:\/\/127\.0\.0\.1:\d+)/);
      if (match) { clearTimeout(timeout); resolve(match[1]); }
    });
    server.on('error', err => { clearTimeout(timeout); reject(err); });
    server.on('exit', code => {
      clearTimeout(timeout);
      reject(new Error('Uvicorn exited: ' + code + '\n' + output.join('')));
    });
  });
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    timeout: 12_000,
  });
  const page = await browser.newPage({viewport: {width: 1440, height: 1000}});
  page.setDefaultTimeout(8_000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const headers = {'X-MGL-Review': '1'};
  const login = await page.request.post(base + '/api/login', {headers, data: {id: 'fixture', token}});
  assert.equal(login.status(), 200);
  const data = await readFile(fixture);
  const upload = await page.request.post(base + '/api/upload?title=QA-fixture', {headers, data});
  assert.equal(upload.status(), 200, await upload.text());
  const {revision} = await upload.json();
  await page.goto(base + '/drawing-qa');
  await page.locator('#run').click();
  await page.getByRole('button', {name: /2-р хуудас · Хуудасны дугаар давхардсан/}).click();
  await page.locator('#drawing').waitFor({state: 'visible'});
  const snapshot = await (await page.request.get(base + '/api/revisions/' + revision + '/qa')).json();
  const finding = snapshot.report.findings.find(item => item.page === 2 && item.rule === 'duplicate_sheet_id');
  const image = await page.locator('#preview').boundingBox();
  const region = await page.locator('#region').boundingBox();
  const [left, top, right, bottom] = finding.region;
  for (const [actual, expected] of [[region.x-image.x,left*image.width], [region.y-image.y,top*image.height],
    [region.width,(right-left)*image.width], [region.height,(bottom-top)*image.height]]) {
    assert.ok(Math.abs(actual-expected) < 1, 'Overlay must align with the displayed sheet');
  }
  await page.locator('#comment').fill('Синтетик тэмдэглэгээг шалгав.');
  await page.getByRole('button', {name: 'Зөвшөөрөх', exact: true}).click();
  await page.waitForFunction(() => document.getElementById('decision').textContent === 'Зөвшөөрсөн');
  const pdf = await page.request.get(base + '/api/revisions/' + revision + '/qa/export?format=pdf');
  assert.equal(pdf.status(), 200);
  assert.equal((await pdf.body()).subarray(0, 5).toString(), '%PDF-');
  const csv = await page.request.get(base + '/api/revisions/' + revision + '/qa/export?format=csv');
  assert.ok((await csv.text()).includes('Синтетик тэмдэглэгээг шалгав.'));
  assert.deepEqual(errors, []);
  const screenshot = path.join(folder, 'rotated-sheet-overlay.png');
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({path: screenshot});
  result = {browser: browser.version(), screenshot, result: 'passed'};
} finally {
  let complete;
  if (server.exitCode === null && server.pid) {
    complete = once(server, 'exit', {signal: AbortSignal.timeout(15_000)});
    await writeFile(path.join(folder, 'stop'), '');
  }
  const [exit] = await Promise.all([complete, browser?.close()]);
  if (exit && exit[0] !== 0) throw new Error('Local test server did not stop cleanly');
}
console.log(JSON.stringify(result));
