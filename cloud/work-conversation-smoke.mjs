import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const scratchRoot = await realpath(tmpdir());
const scratch = await realpath(await mkdtemp(join(scratchRoot, 'mgl-work-smoke-')));
assert(dirname(scratch) === scratchRoot && basename(scratch).startsWith('mgl-work-smoke-'));
const root = new URL('../', import.meta.url);
const python = process.env.MGL_RENDER_PYTHON || 'python';
const accounts = {
  reviewer: { role: 'reviewer', name: 'Test Reviewer', token: 'reviewer-work-smoke-token' },
  employee: { role: 'employee', name: 'Test Employee', token: 'employee-work-smoke-token' }
};
const headers = { 'X-MGL-Review': '1' };
const instruction = 'Move the door 300 mm so it clears the beam.\nCheck the swing as well.';
const note = 'Moved the frame 300 mm and kept the existing door swing.';
const updatedNote = 'Confirmed the clear opening is 900 mm.';
const request = 'Хаалганы цэвэр өргөнийг шалгана уу.';
let child, browser;
try {
  const config = join(scratch, 'accounts.json'), pdf = join(scratch, 'sample.pdf');
  await writeFile(config, JSON.stringify(accounts));
  execFileSync(python, ['-c', 'from reportlab.pdfgen import canvas; import sys; c=canvas.Canvas(sys.argv[1]); c.drawString(72,700,"Cover"); c.showPage(); c.drawString(72,700,"Door"); c.save()', pdf]);
  const reserve = createServer().listen(0, '127.0.0.1');
  await once(reserve, 'listening');
  const port = reserve.address().port;
  await new Promise(resolve => reserve.close(resolve));
  const origin = 'http://127.0.0.1:' + port;
  child = spawn(python, ['-m','uvicorn','review.app:factory','--factory','--host','127.0.0.1','--port',String(port)],
    { cwd: root, stdio: ['ignore','ignore','inherit'], windowsHide: true,
      env: { ...process.env, MGL_REVIEW_ACCOUNTS: config, MGL_REVIEW_DATA: join(scratch, 'data') } });
  for (let attempt = 0; ; attempt++) {
    if (await fetch(origin).then(response => response.ok).catch(() => false)) break;
    assert(attempt < 80 && child.exitCode === null, 'The local Review service did not start');
    await delay(100);
  }
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined) });
  const reviewer = await browser.newPage({ baseURL: origin, viewport: { width: 1440, height: 900 } });
  const employee = await browser.newPage({ baseURL: origin, viewport: { width: 390, height: 840 } });
  reviewer.setDefaultTimeout(12000);
  employee.setDefaultTimeout(12000);
  const errors = [];
  reviewer.on('pageerror', error => errors.push(error.message));
  employee.on('pageerror', error => errors.push(error.message));
  for (const [id, page] of [['reviewer', reviewer], ['employee', employee]]) {
    const response = await page.request.post('/api/login', { headers, data: { id, token: accounts[id].token } });
    assert.equal(response.status(), 200);
  }
  const upload = await reviewer.request.post('/api/upload?title=Door%20Plan&member=employee', { headers, data: await readFile(pdf) });
  assert.equal(upload.status(), 200, await upload.text());
  const { document: doc, revision } = await upload.json();
  await reviewer.goto('/');
  await reviewer.locator('#catalogUpload').click();
  await reviewer.locator('#uploadForm').getByLabel('Drawing name').fill('Roof Plan');
  await reviewer.getByLabel('Test Employee').check();
  await reviewer.locator('#pdf').setInputFiles(pdf);
  const pendingUpload = reviewer.waitForResponse(response => response.request().method() === 'POST' &&
    new URL(response.url()).pathname === '/api/upload');
  await reviewer.getByRole('button', { name: 'Upload and prepare' }).click();
  const second = await pendingUpload;
  assert.equal(second.status(), 200);
  await reviewer.waitForURL(/\/projects\/[a-f0-9]{32}$/);
  const roof = new URL(reviewer.url()).pathname.split('/').at(-1);
  await reviewer.locator('#stage[data-sheet="1"]').waitFor();
  console.log('PASS catalog upload opens the new PDF on its own route');
  const privateDrawing = await reviewer.request.post('/api/upload?title=Private%20Plan', { headers, data: await readFile(pdf) });
  assert.equal(privateDrawing.status(), 200);
  const { document: hidden } = await privateDrawing.json();
  const assign = await reviewer.request.post(`/api/documents/${doc}/issues`, { headers, data: {
    revision, page:2, assignee:'employee', instruction, priority:'high', due:'2026-12-20',
    shape:{kind:'pin',points:[{x:0.4,y:0.45}]}
  } });
  assert.equal(assign.status(), 200, await assign.text());
  const issue = await assign.json();
  const otherInstruction = 'Confirm the wall alignment.';
  assert.equal((await reviewer.request.post(`/api/documents/${doc}/issues`, { headers, data: {
    revision, page:1, assignee:'employee', instruction:otherInstruction, priority:'normal',
    shape:{kind:'pin',points:[{x:0.5,y:0.5}]}
  } })).status(),200);

  const catalogRequests = [];
  employee.on('request', req => catalogRequests.push(new URL(req.url()).pathname));
  let resumeBoot;
  const bootGate = new Promise(resolve=>{resumeBoot=resolve;});
  await employee.route('**/api/bootstrap',async route=>{await bootGate;await route.continue();},{times:1});
  try {
    await employee.goto('/',{waitUntil:'domcontentloaded'});
    await employee.locator('#bootScreen .skeleton-row').first().waitFor();
    assert(await employee.locator('#login').isHidden());
  } finally { resumeBoot(); }
  await employee.getByRole('heading', { name: 'Review PDFs' }).waitFor();
  assert(await employee.locator('#bootScreen').isHidden());
  assert.deepEqual(await employee.locator('#catalogList a strong').allTextContents(), ['Door Plan', 'Roof Plan']);
  assert.deepEqual(await employee.locator('#catalogList .pdf-version').allTextContents(), ['V1', 'V1']);
  assert.equal(await employee.locator('#viewport').isVisible(), false);
  assert.equal(await employee.getByRole('button', { name: 'Upload PDF' }).count(), 0);
  assert(!catalogRequests.some(path => /\/api\/(documents|revisions)\//.test(path)));
  const search = employee.getByRole('searchbox', { name: 'Search PDFs' });
  await search.fill('nothing');
  await employee.getByText('No PDFs match your search.').waitFor();
  await search.fill('roof');
  const roofLink = employee.getByRole('link', { name: 'Roof Plan' });
  assert.equal(await roofLink.getAttribute('href'), '/projects/' + roof);
  await roofLink.click();
  await employee.locator('#stage[data-sheet="1"]').waitFor();
  assert.equal(new URL(employee.url()).pathname, '/projects/' + roof);
  const {checkMemberMarkup}=await import('./check-member-markup.mjs');
  await checkMemberMarkup(employee,reviewer);
  await employee.reload();
  await employee.locator('#stage[data-sheet="1"]').waitFor();
  await employee.goBack();
  await employee.getByRole('heading', { name: 'Review PDFs' }).waitFor();
  await employee.goto('/projects/' + hidden);
  await employee.getByRole('heading', { name: 'PDF unavailable' }).waitFor();
  assert.equal(await employee.getByText('Private Plan', { exact: true }).count(), 0);
  await employee.getByRole('link', { name: 'Back to all PDFs' }).click();
  await employee.getByRole('heading', { name: 'Review PDFs' }).waitFor();
  console.log('PASS authorized PDF catalog, mobile search, isolated rendering, direct route, refresh, Back and denied route');

  await reviewer.goto('/?issue=' + issue.id);
  await reviewer.locator('#detail').getByText(instruction).waitFor({ timeout: 5000 }).catch(async error => {
    const state = await reviewer.evaluate(() => Object.fromEntries(
      ['detail','reviewPanel','toast'].map(id=>{const element=document.getElementById(id);return [id,[element.hidden,element.innerText]];})));
    throw Error(`Initial correction is hidden: ${JSON.stringify(state)}; ${errors.join(', ')}`, {cause:error});
  });
  assert.equal(new URL(reviewer.url()).pathname, '/projects/' + doc);
  const desktopCorrections=reviewer.locator('.app-header').getByRole('button',{name:'Corrections',exact:true});
  const desktopPanel=reviewer.getByRole('complementary',{name:'Corrections'});
  assert.equal(await desktopCorrections.innerText(),'Corrections');
  assert.equal(await desktopCorrections.getAttribute('aria-expanded'),'true');
  await desktopPanel.getByRole('button',{name:'Close corrections'}).click();
  await desktopPanel.waitFor({state:'hidden'});
  assert.equal(await desktopCorrections.getAttribute('aria-expanded'),'false');
  assert.equal(await desktopCorrections.evaluate(button=>button===document.activeElement),true);
  await desktopCorrections.press('Enter');
  await desktopPanel.getByRole('heading',{name:instruction,exact:true}).waitFor();
  assert.equal(await desktopCorrections.getAttribute('aria-expanded'),'true');
  assert.equal(await desktopPanel.evaluate(panel=>panel===document.activeElement),true);

  await employee.setViewportSize({width:320,height:840});
  await employee.getByRole('link', { name: 'Door Plan' }).click();
  const mobileCorrections=employee.locator('.app-header').getByRole('button',{name:'Corrections',exact:true});
  const mobilePanel=employee.getByRole('complementary',{name:'Corrections'});
  await mobileCorrections.waitFor();
  const phoneToggle=await mobileCorrections.boundingBox();
  assert(phoneToggle.height>=44&&phoneToggle.x+phoneToggle.width<=320);
  assert.equal(await mobileCorrections.getAttribute('aria-expanded'),'false');
  await mobileCorrections.click();
  await mobilePanel.locator('#issueList').getByText(instruction,{exact:true}).waitFor();
  assert.equal(await mobilePanel.locator('#myMarkups').getAttribute('aria-pressed'),'true');
  await mobilePanel.locator('#allMarkups').click();
  await mobilePanel.locator('#myMarkups').click();
  assert.equal(await mobilePanel.locator('#markupSummary').innerText(),'0 of 2 approved');
  assert.equal(await mobilePanel.locator('.correction-status').count(),2);
  assert.deepEqual(await mobilePanel.locator('.correction-ref').allTextContents(),['01','02']);
  await employee.getByRole('button',{name:'Sheets',exact:true}).click();
  await mobilePanel.waitFor({state:'hidden'});
  await employee.getByRole('complementary',{name:'Sheets'}).waitFor();
  await mobileCorrections.click();
  await mobilePanel.locator('#issueList').getByText(instruction,{exact:true}).waitFor();
  await employee.getByRole('complementary',{name:'Sheets'}).waitFor({state:'hidden'});
  await mobilePanel.getByRole('button',{name:'Close corrections'}).click();
  await mobilePanel.waitFor({state:'hidden'});
  await employee.setViewportSize({width:390,height:840});
  await employee.getByRole('link', { name: 'All PDFs', exact: true }).click();
  await employee.getByRole('heading', { name: 'Review PDFs' }).waitFor();
  const employeeInbox=employee.getByRole('dialog',{name:'Notifications'});
  const reviewerInbox=reviewer.getByRole('dialog',{name:'Notifications'});
  await reviewer.locator('#inbox').click();
  await reviewerInbox.getByText('No notifications yet.').waitFor();
  await reviewer.keyboard.press('Escape');
  await reviewerInbox.waitFor({state:'hidden'});
  const inboxDetails=/\/api\/notifications\?details=1$/;
  let allowInbox;
  const inboxGate=new Promise(resolve=>{allowInbox=resolve;});
  await employee.route(inboxDetails,async route=>{
    await inboxGate;
    await route.continue();
  },{times:1});
  await employee.locator('#inbox').click();
  try{
    assert.equal(await employeeInbox.getByRole('status').textContent(),'Loading notifications…');
  }finally{
    allowInbox();
  }
  const assignment=employeeInbox.getByRole('article').filter({hasText:instruction});
  await assignment.getByRole('heading',{name:'New correction'}).waitFor();
  await assignment.getByText('Door Plan · 01 · Sheet 2',{exact:true}).waitFor();
  await assignment.getByText('From Test Reviewer',{exact:true}).waitFor();
  await assignment.getByText('Unread',{exact:true}).waitFor();
  assert.equal(await assignment.locator('.notification-instruction').textContent(),instruction);
  assert.equal(await assignment.locator('.notification-instruction').evaluate(node=>getComputedStyle(node).whiteSpace),'pre-wrap');
  const mobileInbox=await employeeInbox.boundingBox();
  assert(mobileInbox.x>=0&&mobileInbox.x+mobileInbox.width<=390);
  await assignment.getByRole('button',{name:'Open drawing'}).click();
  await employeeInbox.waitFor({state:'hidden'});
  await employee.locator('#stage[data-sheet="2"]').waitFor();
  assert.equal(new URL(employee.url()).pathname, '/projects/' + doc);
  await employee.locator('#detail').getByText(instruction).waitFor();
  await employee.locator('#inbox').click();
  await assignment.getByRole('heading',{name:'New correction'}).waitFor();
  assert.equal(await assignment.getByText('Unread',{exact:true}).count(),0);
  await employeeInbox.getByRole('button',{name:'Close notifications'}).click();
  const desktopWork=reviewer.locator('#workDialog');
  await reviewer.emulateMedia({reducedMotion:'reduce'});
  await reviewer.locator('#myWork').click();
  await desktopWork.getByText('You’re all caught up').waitFor();
  const emptySize=await desktopWork.boundingBox();
  assert(emptySize.width<=480&&emptySize.height<=365);
  assert.equal(await desktopWork.evaluate(dialog=>getComputedStyle(dialog).animationName),'none');
  let unblock, historyRequests=0;
  const holdHistory=()=>new Promise(resolve=>{unblock=resolve;});
  let held=holdHistory();
  const historyPath=/\/api\/my-work\?history=1$/;
  await reviewer.route(historyPath,async route=>{
    historyRequests++;
    await held;
    await route.continue();
  });
  try{
    const requested=reviewer.waitForRequest(historyPath);
    await desktopWork.getByRole('button',{name:'View sent & done'}).click();
    await requested;
    assert.equal(await desktopWork.locator('#workItems').getAttribute('aria-busy'),'true');
    assert.equal(await desktopWork.getByText('Nothing submitted yet').count(),0);
    unblock();
    await desktopWork.getByText('Nothing submitted yet').waitFor();
    await desktopWork.locator('#workActive').click();
    await desktopWork.getByText('You’re all caught up').waitFor();
    held=holdHistory();
    const revalidation=reviewer.waitForRequest(historyPath);
    await desktopWork.locator('#workHistory').click();
    await revalidation;
    await desktopWork.getByText('Nothing submitted yet').waitFor({timeout:1000});
    assert.equal(await desktopWork.locator('#workItems').getAttribute('aria-busy'),'false');
    assert(historyRequests>=1);
  }finally{
    unblock();
    await reviewer.unrouteAll({behavior:'wait'});
  }
  await reviewer.keyboard.press('Escape');
  assert(await desktopWork.isHidden());
  assert(await reviewer.locator('#myWork').evaluate(button=>document.activeElement===button));
  await employee.locator('#myWork').click();
  const firstItem=employee.locator('#workItems .work-item',{hasText:instruction});
  await firstItem.evaluate(button=>button.dataset.rendered='first');
  await employee.locator('#workItems').getByText(otherInstruction).click();
  await employee.locator('#workDetail').getByText(otherInstruction).waitFor();
  await employee.locator('#workBack').click();
  assert.equal(await firstItem.getAttribute('data-rendered'),'first');
  await firstItem.click();
  const conversation = employee.locator('#workDetail');
  await conversation.getByText(instruction).waitFor();
  assert.equal(await conversation.locator('.correction-ref').first().textContent(),'01');
  await conversation.locator('.work-thread-header').getByText('Sheet 2', { exact: true }).waitFor();
  const compose = conversation.getByRole('textbox', { name:'Reply or completion note' });
  if(process.env.MGL_SCREENSHOT_RELEASE==='1'){
    const {screenshotReply}=await import('./screenshot-smoke.mjs');
    await screenshotReply(employee,reviewer,{work:true});
  }
  await conversation.getByRole('button',{name:'Mark done'}).click();
  await conversation.getByText('Describe what you changed before marking it done.').waitFor();
  assert.equal(await conversation.getByRole('button',{name:'Approve',exact:true}).count(),0);
  const comments = '**/api/issues/' + issue.id + '/comments';
  let releaseReply, replyPosts = 0;
  const holdReply = new Promise(resolve => { releaseReply = resolve; });
  await employee.route(comments, async route => {
    if (route.request().method() === 'POST') {
      replyPosts++;
      await holdReply;
    }
    await route.continue();
  });
  try {
    await compose.press('Enter');
    await conversation.getByText('Write a reply first.').waitFor({ timeout: 4000 });
    assert.equal(replyPosts, 0);
    await conversation.getByRole('button',{name:'Давхардсан байна'}).click();
    assert.equal(await compose.inputValue(),'Давхардсан байна');
    assert.equal(replyPosts,0);
    await compose.fill('@Rev');
    await conversation.locator('.mention-menu [role=option]',{hasText:'Test Reviewer'}).click();
    assert.equal(await compose.inputValue(),'@Test Reviewer ');
    assert.equal(replyPosts,0);
    await employee.keyboard.insertText('Should the door swing change?');
    await compose.press('Shift+Enter');
    await employee.keyboard.insertText('Please confirm.');
    const text = await compose.inputValue();
    assert.equal(text, '@Test Reviewer Should the door swing change?\nPlease confirm.');
    assert(await compose.evaluate(input => input.dispatchEvent(
      new KeyboardEvent('keydown', { key:'Enter', bubbles:true, cancelable:true, isComposing:true })
    )));
    assert.equal(replyPosts, 0);
    const sent = employee.waitForRequest(comments);
    await compose.press('Enter');
    assert.deepEqual((await sent).postDataJSON(),{text,mentions:[{id:'reviewer',start:0}]});
    await compose.press('Enter');
    assert.equal(replyPosts, 1);
    releaseReply();
    await conversation.getByText('Should the door swing change?').waitFor();
  } finally {
    releaseReply();
    await employee.unrouteAll({ behavior:'wait' });
  }
  assert.equal(await compose.inputValue(),'');
  await compose.fill(note);
  await compose.evaluate(input=>input.dataset.kept='yes');
  await reviewer.locator('#detail').getByText('Should the door swing change?').waitFor({ timeout: 7000 }).catch(async error => {
    const visible = await reviewer.locator('#detail').innerText();
    const current = await (await reviewer.request.get('/api/issues/' + issue.id)).json();
    throw Error(`Reviewer conversation stayed stale. Detail: ${visible}; message count from API: ${current.comments.length}; page errors: ${errors.join(', ')}`, { cause:error });
  });
  const sidebarCompose = reviewer.locator('#detail').getByRole('textbox', { name:'Reply or completion note' });
  await sidebarCompose.fill('Keep the swing.');
  await sidebarCompose.press('Enter');
  await conversation.getByText('Keep the swing.').waitFor();
  assert.equal(await compose.inputValue(),note);
  assert.equal(await compose.getAttribute('data-kept'),'yes');
  await conversation.getByRole('button',{name:'Mark done'}).click();
  await conversation.getByText('Marked done',{exact:true}).waitFor();
  await conversation.getByText('Awaiting review',{exact:true}).waitFor();
  await conversation.locator('.completion-receipt').getByText('Sent to Test Reviewer for review').waitFor();
  await conversation.getByRole('button',{name:'Next task'}).waitFor();
  assert.equal(await conversation.getByRole('button',{name:'Mark done'}).count(),0);
  await reviewer.locator('#inbox').click();
  const submission=reviewerInbox.getByRole('article').filter({has:reviewer.getByRole('heading',{name:'Ready for review'})});
  await submission.getByText(note,{exact:true}).waitFor();
  await submission.getByText(instruction,{exact:true}).waitFor();
  await reviewerInbox.getByRole('button',{name:'Close notifications'}).click();
  await reviewer.locator('#myWork').click();
  const reviewThread=reviewer.locator('#workDetail');
  await reviewThread.getByText(note).waitFor();
  assert(await reviewThread.getByRole('textbox',{name:'Rejection reason'}).isHidden());
  await reviewThread.getByRole('button',{name:'Request changes'}).click();
  await reviewThread.locator('#workRework').getByRole('button',{name:'Хэмжээс буруу байна'}).click();
  assert.equal(await reviewThread.getByRole('textbox',{name:'Rejection reason'}).inputValue(),'Хэмжээс буруу байна');
  await reviewThread.getByRole('textbox',{name:'Rejection reason'}).fill(request);
  await reviewThread.getByRole('button',{name:'Send request'}).click();

  await conversation.getByText(request).waitFor();
  await compose.fill(updatedNote);
  await conversation.getByRole('button',{name:'Mark done'}).click();
  await conversation.getByText(updatedNote).waitFor();
  await reviewThread.getByText(updatedNote).waitFor();
  await reviewThread.getByRole('button',{name:'Approve',exact:true}).click();
  await conversation.getByText('Done',{exact:true}).first().waitFor();
  await conversation.locator('.completion-receipt').getByText('Approved by Test Reviewer').waitFor();
  await conversation.getByRole('button',{name:'Next task'}).click();
  await conversation.getByText(otherInstruction).waitFor();
  await employee.locator('#workBack').click();
  await employee.locator('#workHistory').click();
  await employee.locator('#workItems').getByText(instruction).click();
  await conversation.getByText(updatedNote).waitFor();
  await conversation.getByRole('button',{name:'Show on drawing'}).click();
  await employee.locator('#stage[data-sheet="2"]').waitFor();
  await employee.locator(`#overlay [data-issue="${issue.id}"]`).waitFor();
  assert.equal(await employee.locator('#markupMeter').evaluate(m=>m.value),1);
  await employee.locator('#inbox').click();
  const rework=employeeInbox.getByRole('article').filter({has:employee.getByRole('heading',{name:'Changes requested'})});
  await rework.getByText(request,{exact:true}).waitFor();
  await rework.getByText(instruction,{exact:true}).waitFor();
  await employeeInbox.getByRole('heading',{name:'Correction approved'}).waitFor();
  await employeeInbox.getByRole('button',{name:'Close notifications'}).click();
  const mark = `#overlay [data-issue="${issue.id}"]`;
  assert.equal(await employee.locator('#detail').getByRole('button',{name:'Delete markup'}).count(),0);
  await reviewThread.getByRole('button',{name:'Show on drawing'}).click();
  await reviewer.locator('#stage[data-sheet="2"]').waitFor();
  await reviewer.getByRole('button',{name:'Select markup',exact:true}).click();
  await reviewer.locator(mark+' circle').click();
  await reviewer.locator('#detail').getByRole('button',{name:'Delete markup'}).click();
  const confirmation=reviewer.locator('#deleteMarkupDialog');
  await confirmation.getByText(instruction,{exact:true}).waitFor();
  await confirmation.getByRole('button',{name:'Cancel',exact:true}).click();
  assert.equal(await reviewer.locator(mark).count(),1);

  await reviewer.waitForFunction(()=>document.activeElement?.dataset.tool==='select');
  await reviewer.keyboard.press('Delete');
  await confirmation.getByRole('button',{name:'Delete markup',exact:true}).click({timeout:6000});
  await confirmation.waitFor({state:'hidden'});
  await reviewer.locator(mark).waitFor({state:'detached'});
  await employee.locator(mark).waitFor({state:'detached'});
  assert.equal((await employee.request.get('/api/issues/'+issue.id)).status(),404);
  await employee.locator('#inbox').click();
  await employeeInbox.getByText(otherInstruction,{exact:true}).waitFor();
  assert.equal(await employeeInbox.getByText(instruction,{exact:true}).count(),0);
  await employeeInbox.getByRole('button',{name:'Close notifications'}).click();
  const remaining=await (await reviewer.request.get(`/api/documents/${doc}/issues`)).json();
  assert.deepEqual(remaining.map(item=>item.instruction),[otherInstruction]);
  await employee.locator('#myWork').click();
  await employee.locator('#workHistory').click();
  await employee.locator('#workItems').getByText('Nothing submitted yet').waitFor();
  assert.deepEqual(errors, []);
  console.log('PASS Corrections sidebar reopening by keyboard and mobile, notification text, read state, Work conversation and live deletion');
} finally {
  await browser?.close();
  if (child && child.exitCode === null && child.signalCode === null) {
    child.kill();
    await once(child, 'exit');
  }
  await rm(scratch, { recursive:true, force:true });
}
