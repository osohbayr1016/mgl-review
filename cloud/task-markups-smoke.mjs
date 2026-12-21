// Load staged or public viewer files. All API requests use the local packaged Worker.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright';
import {PDFDocument,PDFName} from 'pdf-lib';
import {doc,revision,fixture} from './layer-fixture.mjs';

const dist=pathToFileURL(resolve(process.argv[2]||'dist')+'/');
const live=process.argv.includes('--live'),origin='https://mgl-review.pages.dev';
const {default:worker}=await import(new URL('_worker.js',dist));
const pdf=await PDFDocument.create();
for(let n=1;n<=5;n++)pdf.addPage([600,800]).drawText('Sheet '+n);
const {request,sqlite}=await fixture(worker,Buffer.from(await pdf.save()));
sqlite.exec('UPDATE revisions SET pages=5');
for(let n=2;n<=5;n++)sqlite.prepare('INSERT INTO review_prepared_pages(revision,page,width,height,scale) VALUES(?,?,600,800,1)').run(revision,n);
const browser=await chromium.launch({channel:process.env.PLAYWRIGHT_BROWSER_CHANNEL||'msedge'});
const errors=[],writes=[];
let holdAssignment;
async function viewer(actor,width=1440){
  const tab=await browser.newPage({viewport:{width,height:900},serviceWorkers:'block'});
  tab.setDefaultTimeout(8000);
  tab.on('pageerror',e=>{errors.push(e.message);console.error(e.message);});
  await tab.routeWebSocket('**/*',ws=>ws.close());
  await tab.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),path=url.pathname;
    if(url.origin!==origin)return route.abort();
    if(path.startsWith('/api/')){
      if(req.method()!=='GET'){
        if(holdAssignment&&path.endsWith('/issues')){
          await holdAssignment.promise;
          return route.fulfill({status:503,json:{detail:'Retry task'}});
        }
        writes.push(req.method()+' '+path);
      }
      const res=await request(path.slice(5)+url.search,actor,req.method(),req.postDataJSON(),req.headers().range);
      return route.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body:Buffer.from(await res.arrayBuffer())});
    }
    if(req.method()!=='GET')return route.abort();
    if(live)return route.continue();
    const file=new URL(path.startsWith('/projects/')?'index.html':path.slice(1),dist);
    if(!file.href.startsWith(dist.href))return route.abort();
    const body=await readFile(file).catch(()=>null);
    const contentType=path.endsWith('.svg')?'image/svg+xml':path.endsWith('.css')?'text/css':path.endsWith('.js')||path.endsWith('.mjs')?'text/javascript':'text/html';
    return body?route.fulfill({body,contentType}):route.fulfill({status:404});
  });
  await tab.goto(origin+'/projects/'+doc);
  await tab.locator('#stage .prepared-sheet').waitFor();
  return tab;
}
async function draw(tab,x,y,dx=0,dy=0){
  const b=await tab.locator('#overlay').boundingBox();
  const a=b.x+b.width*x,c=b.y+b.height*y;
  await tab.mouse.move(a,c);
  await tab.mouse.down();
  if(dx||dy)await tab.mouse.move(a+b.width*dx,c+b.height*dy,{steps:6});
  await tab.mouse.up();
}
const count=(tab,n)=>tab.locator('#taskCount',{hasText:n+' markup'}).waitFor();
async function simpleTask(tab,shot){
  await tab.locator('#taskOptions[aria-expanded=false]').waitFor();
  assert.deepEqual(await tab.locator('#draft button:visible').evaluateAll(list=>list.map(b=>b.id)),
    ['taskOptions','assignee','assignSubmit']);
  assert.deepEqual(await tab.locator('#draft :is(input,select,textarea):visible').evaluateAll(list=>list.map(n=>n.id)),
    ['markPicker','markNote','instruction']);
  assert.ok(await tab.locator('#drawingHint').isHidden());
  const size=await tab.locator('#reviewBody').evaluate(body=>({
    width:body.scrollWidth-body.clientWidth,height:body.scrollHeight-body.clientHeight
  }));
  assert.ok(size.width<=1&&size.height<=1,JSON.stringify(size));
  if(shot&&process.env.MGL_TASK_SCREEN)await tab.locator('#reviewPanel').screenshot({
    path:process.env.MGL_TASK_SCREEN.replace('.png','-'+shot+'.png'),animations:'disabled'
  });
}
async function sheet(tab,n){
  await tab.click('#pageList [data-page="'+n+'"]');
  await tab.locator('#stage[data-sheet="'+n+'"] .prepared-sheet').waitFor();
  await tab.waitForFunction(()=>{
    const b=document.querySelector('#overlay').getBoundingClientRect();
    const v=document.querySelector('#viewport').getBoundingClientRect();
    return b.top>=v.top-2&&b.bottom<=v.bottom+2;
  });
}
async function checkStatuses(tab,n,status='Not published'){
  const badges=tab.locator('#stage .draft-status');
  assert.deepEqual(await badges.allTextContents(),Array(n).fill(status));
  assert.equal(await tab.locator('#overlay [data-draft]').count(),n);
}
const title='Хаалганы гурван байршлыг шалгах';
async function publishedRemoval(){
  sqlite.exec(`UPDATE accounts SET role='employee' WHERE id='other';
    INSERT INTO members VALUES('${doc}','other')`);
  const instruction='Хаалганы байршил шалгах';
  const notes=['Баруун хэсэг','Ханын уулзвар','Давхардсан','Хэмжээс','Баганын байрлал','Хаалганы чиглэл','Гарц'];
  const [first,...additional]=notes.map((note,index)=>{
    const x=.12+.30*(index%3),y=.17+.27*Math.floor(index/3);
    return {kind:index===5?'arrow':'cloud',points:[{x,y},{x:x+.14,y:y+.09}],note,page:1};
  });
  const result=await request('documents/'+doc+'/issues','peer','POST',{
    revision,page:1,instruction,shape:{...first,additional},assignee:'other',priority:'high'
  });
  assert.equal(result.status,200);
  const job=await result.json();
  const creator=await viewer('peer');
  const card=creator.locator('.issue-with-delete',{hasText:instruction});
  const dialog=creator.locator('#deleteMarkupDialog');
  const rows=creator.locator('#detail .task-mark');
  const marks=creator.locator('#overlay [data-issue="'+job.id+'"]');
  const submit=creator.locator('#confirmDeleteMarkup');
  const cancel=dialog.locator('[data-close]');
  const screen=async (selector,shot)=>{
    if(process.env.MGL_TASK_SCREEN)await creator.locator(selector).screenshot({
      path:process.env.MGL_TASK_SCREEN.replace('.png','-'+shot+'.png'),animations:'disabled'
    });
  };
  const countBefore=writes.length;
  await card.locator('.issue-delete').click();
  assert.match(await dialog.innerText(),/Delete entire task\?.*all 7 markups/s);
  await cancel.click();
  await card.locator('button.issue').click();
  await rows.nth(6).waitFor();
  assert.equal(await rows.locator('.remove-task-mark').count(),7);
  assert.equal(await creator.locator('#stage .markup-trash').count(),0);
  await creator.locator('#detail .resize-marks').press('End');
  await screen('#detail .task-overview','seven');
  await rows.nth(2).locator('.remove-task-mark').click();
  assert.match(await dialog.innerText(),/Давхардсан.*6 markups/s);
  await screen('#deleteMarkupDialog','one');
  await cancel.click();
  assert.equal(writes.length,countBefore);
  await creator.click('#fit');
  await creator.click('[data-tool="select"]:visible');
  await creator.keyboard.press('Delete');
  assert.ok(await dialog.isHidden());
  await marks.nth(2).locator('.cloud-comment').click();
  const trash=creator.locator('#stage .markup-trash');
  await trash.waitFor();
  assert.equal(await trash.getAttribute('aria-label'),'Delete this markup');
  await creator.keyboard.press('Delete');
  assert.match(await dialog.innerText(),/Давхардсан/);
  await cancel.click();
  await trash.click();
  assert.match(await dialog.innerText(),/Давхардсан/);
  await submit.click();
  await dialog.waitFor({state:'hidden'});
  assert.equal(writes.at(-1),'DELETE /api/issues/'+job.id+'/task-mark');
  assert.equal(await marks.count(),6);
  assert.deepEqual(await rows.locator('.mark-description').allTextContents(),notes.filter((_,index)=>index!==2));
  await creator.reload();
  await rows.nth(5).waitFor();
  assert.equal(await rows.count(),6);
  await rows.first().locator('.remove-task-mark').click();
  const route='issues/'+job.id;
  // Another tab removed a different mark after confirmation opened.
  assert.equal((await request(route+'/task-mark','owner','DELETE',{version:1,index:5})).status,200);
  await submit.click();
  await dialog.locator('#deleteMarkupError',{hasText:'changed'}).waitFor();
  assert.ok(await submit.isDisabled());
  await cancel.click();
  assert.equal(await rows.count(),5);
  await rows.first().locator('.remove-task-mark').click();
  await submit.click();
  await dialog.waitFor({state:'hidden'});
  const remaining=await (await request(route,'other')).json();
  assert.equal(remaining.shape.note,notes[1]);
  assert.equal(remaining.shape.additional.length,3);
  assert.equal(remaining.correction_number,job.correction_number);
  assert.equal(remaining.assignee,'other');
  const assignee=await viewer('other');
  await assignee.locator('#issueList .issue',{hasText:instruction}).click();
  await assignee.locator('#detail .task-overview').waitFor();
  assert.equal(await assignee.locator('#detail .task-mark').count(),4);
  assert.equal(await assignee.locator('#detail .remove-task-mark,#detail .markup-delete-button').count(),0);
  await creator.click('#reviewBack');
  await screen('.issue-with-delete:has-text("'+instruction+'")','card');
  await card.locator('.issue-delete').click();
  assert.match(await dialog.innerText(),/all 4 markups/);
  await submit.click();
  await dialog.waitFor({state:'hidden'});
  assert.equal(await card.count(),0);
  assert.equal(await marks.count(),0);
  assert.equal((await request(route,'other')).status,404);
  assert.deepEqual(await (await request('my-work','other')).json(),[]);
  console.log('PASS non-owner creator, seven marks, keyboard, canvas, row, cancel, stale selection, reload and separate task deletion');
}
const notes=['Ханын уулзварыг шалгах','Хаалганы нээгдэх чиглэлийг өөрчлөх',
  'Өргөнийг 900 мм болгох.\nШинэ хэмжээг төлөвлөгөөнд тусгана уу.',
  'Хэмжээсийн шугамыг зөөх','Хаалга 4'];
async function dragGrip(tab,selector,x,y){
  const grip=tab.locator(selector);
  await grip.scrollIntoViewIfNeeded();
  const b=await grip.boundingBox(),left=b.x+b.width/2,top=b.y+b.height/2;
  await tab.mouse.move(left,top);
  await tab.mouse.down();
  await tab.mouse.move(left+x,top+y,{steps:6});
  await tab.mouse.up();
}
try{
  const tab=await viewer('owner');
  assert.equal(await tab.inputValue('#markupMode'),'task');
  await tab.selectOption('#markupMode','separate');
  await tab.click('#addPin');
  await draw(tab,.8,.8);
  await tab.fill('#instruction','Unrelated draft');
  assert.match(await tab.textContent('#draftHint'),/live preview.*Save markup/);
  await tab.click('#reviewBack');
  await checkStatuses(tab,1);
  await tab.selectOption('#markupMode','task');
  await tab.click('#addPin');
  await draw(tab,.2,.25);
  await count(tab,1);
  await tab.fill('#markNote','Гарц');
  assert.ok(await tab.isDisabled('#assignSubmit'));
  await tab.fill('#instruction',title);
  await tab.click('#assignee');
  await tab.click('[data-assignee-id="peer"]');
  await tab.click('#taskOptions');
  await tab.selectOption('#priority','high');
  await tab.fill('#due','2027-01-22');
  await tab.click('.tool-rail > [data-tool="cloud"]');
  await draw(tab,.4,.36,.19,.15);
  await tab.fill('#markNote','Ханын уулзвар');
  await draw(tab,.45,.63,.2,.14);
  await count(tab,3);
  await tab.click('#undo');
  await count(tab,2);
  await checkStatuses(tab,3);
  await tab.click('#redo');
  await count(tab,3);
  await checkStatuses(tab,4);
  await tab.click('.tool-rail > [data-tool="arrow"]');
  await draw(tab,.8,.4,-.15,.09);
  await tab.fill('#markNote','Хаалга');
  await count(tab,4);
  await tab.locator('#taskMarks .icon-button').nth(2).click();
  await count(tab,3);
  await tab.reload();
  await tab.locator('#stage .prepared-sheet').waitFor();
  await count(tab,3);
  assert.equal(await tab.inputValue('#instruction'),title);
  assert.equal(await tab.textContent('#assigneeValue'),'peer');
  assert.equal(await tab.inputValue('#priority'),'high');
  assert.equal(await tab.inputValue('#due'),'2027-01-22');
  assert.equal(await tab.textContent('#draftPosition'),'2 / 2');
  assert.ok(await tab.isHidden('#taskMarks'));
  await tab.click('#taskOptions');
  assert.equal(await tab.locator('#taskMarks [aria-current] .mark-description').textContent(),'Хаалга');
  await tab.locator('#taskMarks .task-mark button:first-child').nth(1).click();
  assert.equal(await tab.inputValue('#markNote'),'Ханын уулзвар');
  await tab.selectOption('#markPicker',{index:2});
  assert.equal(await tab.inputValue('#markNote'),'Хаалга');
  await tab.click('#taskOptions');
  assert.ok(await tab.isHidden('#priority'));
  assert.ok(await tab.isHidden('#due'));
  assert.deepEqual(writes,[]);
  await checkStatuses(tab,4);
  assert.match(await tab.textContent('#draftHint'),/Assign task/);
  if(process.env.MGL_TASK_SCREEN)await tab.screenshot({path:process.env.MGL_TASK_SCREEN,animations:'disabled'});
  holdAssignment=Promise.withResolvers();
  await tab.click('#assignSubmit');
  await tab.locator('#draftStatus',{hasText:'Saving…'}).waitFor();
  await checkStatuses(tab,4);
  holdAssignment.resolve();
  await tab.locator('#toast',{hasText:'Retry task'}).waitFor();
  await count(tab,3);
  await checkStatuses(tab,4);
  assert.equal(await tab.textContent('#draftStatus'),'Draft');
  holdAssignment=null;
  await tab.click('#assignSubmit');
  await tab.locator('#detail .task-overview').waitFor();
  assert.deepEqual(writes,['POST /api/documents/'+doc+'/issues']);
  const issue=sqlite.prepare('SELECT * FROM issues WHERE instruction=?').get(title);
  assert.equal(issue.assignee,'peer');
  assert.deepEqual(JSON.parse(issue.shape).additional.map(i=>i.kind),['cloud','arrow']);
  await checkStatuses(tab,1);
  const selector='#overlay [data-issue="'+issue.id+'"]';
  assert.deepEqual(await tab.locator(selector+' .correction-number').allTextContents(),['02','02','02']);
  await tab.click('#resumeDraft');
  assert.equal(await tab.inputValue('#instruction'),'Unrelated draft');
  await tab.click('#makeTask');
  await tab.click('#fit');
  await draw(tab,.2,.5);
  await count(tab,2);
  await tab.click('#taskOptions');
  tab.once('dialog',dialog=>dialog.accept());
  await tab.click('#cancelDraft');
  await checkStatuses(tab,0);
  assert.ok(await tab.isDisabled('#undo'));
  assert.ok(await tab.isDisabled('#redo'));
  console.log('PASS one creation, shared fields, independent draft, undo, redo, reload, failure, retry, cancellation');
  const peer=await viewer('peer');
  await peer.locator('#issueList button',{hasText:title}).click();
  await peer.locator('.task-overview').waitFor();
  assert.match(await peer.locator('.task-overview').innerText(),/Ханын уулзвар/);
  assert.match(await peer.locator('.task-overview').innerText(),/Хаалга/);
  assert.deepEqual(await peer.locator('.task-overview .mark-description').allTextContents(),['Гарц','Ханын уулзвар','Хаалга']);
  assert.equal(await peer.locator(selector).count(),3);
  await checkStatuses(peer,0);
  await peer.locator('.task-overview .task-mark button').last().click();
  await peer.getByRole('button',{name:'Show all',exact:true}).click();
  await peer.click('#fit');
  await peer.click('[data-tool="select"]:visible');
  await peer.locator(selector+'[data-kind="cloud"] .cloud-comment').click();
  await peer.locator('#detail .task-mark [aria-current] .mark-description',{hasText:'Ханын уулзвар'}).waitFor();
  await peer.getByRole('button',{name:'Edit task',exact:true}).click();
  await count(peer,3);
  assert.equal(await peer.inputValue('#markNote'),'Ханын уулзвар');
  await peer.fill('#markNote','Зассан тайлбар');
  await checkStatuses(peer,3,'Unsaved edit');
  assert.match(await peer.textContent('#draftHint'),/saved version.*Save task/);
  assert.ok(await peer.isDisabled('#assignee'));
  await peer.click('#taskOptions');
  assert.ok(await peer.isHidden('#due'));
  await peer.locator('#taskMarks .icon-button').first().click();
  await count(peer,2);
  await peer.click('#moreMarks');
  await draw(peer,.3,.27);
  await count(peer,3);
  await peer.fill('#markNote','Шинэ орц');
  await peer.click('#assignSubmit');
  await peer.locator('.task-overview').waitFor();
  assert.deepEqual(await peer.locator('#detail .mark-description').allTextContents(),['Зассан тайлбар','Хаалга','Шинэ орц']);
  await checkStatuses(peer,0);
  assert.equal(writes.at(-1),'PATCH /api/issues/'+issue.id+'/markup');
  await tab.reload();
  await tab.locator(selector+'[data-kind="pin"]').waitFor();
  assert.deepEqual(await tab.locator(selector).evaluateAll(nodes=>nodes.map(n=>n.dataset.kind)),['cloud','arrow','pin']);
  const row=sqlite.prepare('SELECT version,priority,due FROM issues WHERE id=?').get(issue.id);
  assert.deepEqual({...row},{version:1,priority:'high',due:'2027-01-22'});
  console.log('PASS shared correction number, recipient navigation and versioned edit, reviewer reload');
  const phone=await viewer('owner',390);
  await phone.click('#toggleReview');
  await phone.click('#addPin');
  await draw(phone,.3,.35);
  await draw(phone,.6,.5);
  await checkStatuses(phone,2);
  await phone.click('#taskDetails');
  await count(phone,2);
  await simpleTask(phone,'mobile');
  await phone.setViewportSize({width:320,height:568});
  await simpleTask(phone,'small');
  await phone.fill('#markNote','Утас');
  await phone.selectOption('#markPicker',{index:0});
  assert.equal(await phone.inputValue('#markNote'),'');
  await phone.selectOption('#markPicker',{index:1});
  assert.equal(await phone.inputValue('#markNote'),'Утас');
  assert.ok(await phone.locator('#reviewBody').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  assert.equal(writes.length,2);
  assert.deepEqual(errors,[]);
  console.log('PASS mobile continuous placement, details and no implicit assignment');
  const author=await viewer('owner');
  const instruction='Check all sheets';
  await author.click('.tool-rail > [data-tool="cloud"]');
  await draw(author,.16,.21,.17,.12);
  await simpleTask(author,'first');
  await author.fill('#instruction',instruction);
  await author.click('#assignee');
  await author.click('[data-assignee-id="peer"]');
  await draw(author,.54,.18,.23,.15);
  await count(author,2);
  for(const n of [2,3,4,5]){
    await sheet(author,n);
    assert.equal(await author.inputValue('#instruction'),instruction);
    assert.equal(await author.textContent('#assigneeValue'),'peer');
    assert.equal(await author.locator('#overlay [data-draft]').count(),0);
    assert.ok(await author.isHidden('#labelField'));
    assert.ok(await author.isHidden('#markNote'));
    await draw(author,.17,.2,.16,.1);
    if(n===4){
      for(const [x,y] of [[.55,.22],[.16,.46],[.53,.46],[.36,.7]])await draw(author,x,y,.18,.11);
      await simpleTask(author);
      await author.click('[data-tool="select"]:visible');
      await draw(author,.17,.24);
      assert.equal(await author.locator('#markPicker').evaluate(s=>s.selectedIndex),0);
      await author.fill('#markNote',notes[0]);
      for(let index=1;index<notes.length;index++){
        await author.selectOption('#markPicker',{index});
        assert.equal(await author.inputValue('#markNote'),'');
        await author.fill('#markNote',notes[index]);
      }
      assert.equal(await author.inputValue('#instruction'),instruction);
      await author.click('#fit');
      await author.click('.tool-rail > [data-tool="cloud"]');
      await simpleTask(author);
      await checkStatuses(author,5);
    }
  }
  await count(author,10);
  await author.click('#undo');
  await count(author,9);
  await author.click('#redo');
  await count(author,10);
  assert.equal(await author.textContent('#taskCount'),'5 sheets · 10 markups');
  assert.equal(await author.locator('#draftPicker').isHidden(),true);
  await author.reload();
  await author.locator('#stage .prepared-sheet').waitFor();
  await count(author,10);
  assert.equal(await author.inputValue('#instruction'),instruction);
  assert.equal(await author.textContent('#assigneeValue'),'peer');
  assert.deepEqual(await author.locator('#pageList .task-badge').allTextContents(),['2','1','1','5','1']);
  await sheet(author,4);
  await simpleTask(author,'ready');
  await author.click('#taskOptions');
  assert.equal(await author.locator('#taskMarks .task-mark').count(),5);
  assert.equal(await author.inputValue('#markNote'),'Хаалга 4');
  assert.deepEqual(await author.locator('#taskMarks .mark-description').allTextContents(),notes);
  if(process.env.MGL_TASK_SCREEN)await author.locator('#reviewPanel').screenshot({
    path:process.env.MGL_TASK_SCREEN.replace('.png','-options.png'),animations:'disabled'
  });
  await author.click('#taskOptions');
  await simpleTask(author);
  if(process.env.MGL_TASK_SCREEN)await author.screenshot({path:process.env.MGL_TASK_SCREEN,animations:'disabled'});
  await author.click('#assignSubmit');
  await author.locator('#detail .task-overview').waitFor();
  const job=sqlite.prepare('SELECT * FROM issues WHERE instruction=?').get(instruction);
  assert.equal(job.page,1);
  assert.equal(job.assignee,'peer');
  assert.deepEqual(JSON.parse(job.shape).additional.map(s=>s.page),[1,2,3,4,4,4,4,4,5]);
  assert.deepEqual(JSON.parse(job.shape).additional.filter(s=>s.page===4).map(s=>s.note),notes);
  assert.equal(writes.length,3);
  await author.click('#toggleLayers');
  const download=author.waitForEvent('download',{timeout:20000});
  author.once('dialog',dialog=>dialog.accept());
  await author.getByRole('button',{name:'Export PDF',exact:true}).click();
  const copy=await PDFDocument.load(await readFile(await (await download).path()));
  assert.equal(copy.getPageCount(),5);
  for(const page of copy.getPages()){
    const images=page.node.Resources().lookup(PDFName.of('XObject'));
    assert.equal(images?.keys().length,1,'one markup layer on each marked page');
  }
  console.log('PASS layered export contains a markup overlay on each of five sheets');
  const member=await viewer('peer');
  await member.click('#myWork');
  const card=member.locator('#workItems [data-issue="'+job.id+'"]');
  await card.click();
  assert.match(await card.innerText(),/5 sheets · 10 markups/);
  const rows=member.locator('#workDetail .task-sheet');
  await rows.first().waitFor();
  assert.deepEqual(await rows.locator('span:last-child').allTextContents(),['2 markups','1 markup','1 markup','5 markups','1 markup']);
  if(process.env.MGL_WORK_SCREEN)await member.screenshot({path:process.env.MGL_WORK_SCREEN,animations:'disabled'});
  await rows.nth(3).click();
  await member.locator('#stage[data-sheet="4"] .prepared-sheet').waitFor();
  await member.locator('#detail .task-overview .task-mark').last().waitFor();
  const saved='#overlay [data-issue="'+job.id+'"]';
  assert.equal(await member.locator(saved).count(),5);
  assert.match(await member.locator('#detail .task-mark').last().innerText(),/Хаалга 4/);
  assert.deepEqual(await member.locator('#detail .mark-description').allTextContents(),notes);
  const height=async()=>Math.round((await member.locator('#detail .task-parts').boundingBox()).height);
  const width=async()=>Math.round((await member.locator('#reviewPanel').boundingBox()).width);
  const initialHeight=await height(),initialWidth=await width();
  await dragGrip(member,'#detail .resize-marks',0,-60);
  assert.equal(await height(),initialHeight-60);
  await member.locator('#detail .resize-marks').press('ArrowDown');
  assert.equal(await height(),initialHeight-36);
  await dragGrip(member,'#resizeReview',64,0);
  assert.equal(await width(),initialWidth-64<318?318:initialWidth-64);
  await dragGrip(member,'#resizeReview',-84,0);
  assert.ok(await width()>initialWidth);
  const savedWidth=await width();
  assert.ok(await member.locator('#detail .task-parts').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await member.reload();
  await member.locator('#stage .prepared-sheet').waitFor();
  await member.locator('#detail .task-sheet[data-sheet="4"]').click();
  await member.locator('#stage[data-sheet="4"] .prepared-sheet').waitFor();
  assert.equal(await height(),initialHeight-36);
  assert.equal(await width(),savedWidth);
  await dragGrip(member,'#detail .resize-marks',0,175);
  assert.ok(await height()>initialHeight);
  if(process.env.MGL_TASK_SCREEN)await member.locator('#detail .task-overview').screenshot({
    path:process.env.MGL_TASK_SCREEN.replace('.png','-notes.png'),animations:'disabled'
  });
  console.log('PASS individual multiline notes and persisted markup list height and panel width');
  await member.locator('#detail .task-mark button').last().click();
  await member.locator('#detail .task-sheet[data-sheet="1"]').click();
  await member.locator('#stage[data-sheet="1"] .prepared-sheet').waitFor();
  assert.equal(await member.locator(saved).count(),2);
  await member.getByRole('button',{name:'Edit task',exact:true}).click();
  await count(member,10);
  await member.click('#taskOptions');
  for(let n=0;n<2;n++)await member.locator('#taskMarks .icon-button').first().click();
  await count(member,8);
  assert.equal(await member.locator(saved).count(),0);
  await member.click('#assignSubmit');
  await member.locator('#detail .task-overview').waitFor();
  assert.equal(sqlite.prepare('SELECT page FROM issues WHERE id=?').get(job.id).page,2);
  await member.reload();
  await member.locator('#stage .prepared-sheet').waitFor();
  assert.equal(await member.locator('[data-draft]').count(),0);
  assert.equal(writes.length,4);
  const tools=await viewer('owner');
  await tools.click('.tool-rail > [data-tool="text"]');
  await draw(tools,.3,.3);
  await tools.fill('#drawingLabel','Хаалга');
  await tools.fill('#markNote','Бичвэрийг зөөх');
  assert.equal(await tools.inputValue('#drawingLabel'),'Хаалга');
  assert.equal(await tools.inputValue('#instruction'),'');
  await tools.click('#moreTools');
  await tools.click('[data-tool="hyperlink"]');
  await draw(tools,.45,.56,.2,.12);
  await tools.fill('#linkAddress','https://example.org/drawing');
  assert.equal(await tools.getAttribute('#taskOptions','aria-expanded'),'false');
  await tools.click('.tool-rail > [data-tool="cloud"]');
  await draw(tools,.22,.66,.24,.1);
  await count(tools,3);
  await simpleTask(tools);
  await tools.selectOption('#markPicker',{index:0});
  assert.equal(await tools.inputValue('#drawingLabel'),'Хаалга');
  assert.equal(await tools.inputValue('#markNote'),'Бичвэрийг зөөх');
  assert.equal(writes.length,4);
  const single=await viewer('owner');
  await single.click('#addPin');
  await draw(single,.1,.6);
  const longNote='А'.repeat(720)+'\nТөгсгөл';
  await single.fill('#markNote',longNote);
  await single.fill('#instruction','Нэг тэмдэглэгээ');
  await single.click('#assignee');
  await single.click('[data-assignee-id="peer"]');
  await single.click('#assignSubmit');
  const savedNote=single.locator('#detail .mark-description');
  await savedNote.waitFor();
  assert.equal(await savedNote.textContent(),longNote);
  assert.ok(await single.locator('#reviewBody').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  assert.ok(await savedNote.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  assert.equal(writes.length,5);
  console.log('PASS single markup, wrapped long text, selected saved note and edit');
  console.log('PASS three controls by default, short phone layout, optional fields, text and link inputs');
  await publishedRemoval();
  const small=await viewer('owner',390);
  await small.click('#toggleReview');
  await small.locator('#issueList .issue',{hasText:instruction}).click();
  await small.locator('#detail .task-sheet[data-sheet="4"]').click();
  await small.locator('#stage[data-sheet="4"] .prepared-sheet').waitFor();
  await small.click('#toggleReview');
  const fourth=small.locator('#detail .task-mark');
  await fourth.nth(1).locator('.remove-task-mark').click();
  assert.match(await small.innerText('#deleteMarkupDescription'),/Sheet 4 · 2\. Revision cloud/);
  assert.ok((await small.innerText('#deleteMarkupDescription')).includes(notes[1]));
  await small.click('#confirmDeleteMarkup');
  await small.locator('#deleteMarkupDialog').waitFor({state:'hidden'});
  assert.deepEqual(await fourth.locator('.mark-description').allTextContents(),notes.filter((_,i)=>i!==1));
  const after=await (await request('issues/'+job.id,'peer')).json();
  assert.equal(after.page,2);
  assert.deepEqual(after.shape.additional.map(s=>s.page),[3,4,4,4,4,5]);
  console.log('PASS 390px sheet-local selection removes only the matching global mark');
  assert.deepEqual(errors,[]);
  console.log('PASS default PDF task, 5 sheets, 10 marks, reload, My work, grouped navigation, move first sheet in one edit');
}catch(error){
  if(process.env.MGL_TASK_SCREEN)for(const [n,context] of browser.contexts().entries()){
    await context.pages()[0]?.screenshot({path:process.env.MGL_TASK_SCREEN.replace('.png','-fail'+n+'.png')}).catch(()=>{});
  }
  throw error;
}finally{
  await browser.close();
  sqlite.close();
}
