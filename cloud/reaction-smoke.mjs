// Local Workers, D1, R2 and two isolated browser contexts. No production accounts.
import {chromium} from 'playwright';
import {build} from 'esbuild';
import {readFileSync, readdirSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {join,resolve,extname,sep} from 'node:path';
import assert from 'node:assert/strict';
import {openAssigneePicker,pickAssignee} from './assignee-picker-test.mjs';
import {drawing,doc,revision} from './layer-fixture.mjs';
import {digest} from './http.mjs';

const require=createRequire(import.meta.url);
const miniflare=require(process.env.MINIFLARE_PATH || 'miniflare');
const {Miniflare}=miniflare;
// Miniflare 5 converts the earlier single-Worker options with its own helper.
const v4Options=options=>miniflare.convertV4MiniflareOptions?.(options)??options;
const pagesWorker=process.env.MGL_PAGES_WORKER || './worker.mjs';
const teamWorker=process.env.MGL_TEAM_WORKER || './team-worker.mjs';
const bundle=await build({stdin:{contents:`export {default} from ${JSON.stringify(pagesWorker)}; export {ReviewRoom} from ${JSON.stringify(teamWorker)};`,
  resolveDir:process.cwd()},bundle:true,write:false,format:'esm',external:['cloudflare:workers'],target:'es2023'});
const mf=new Miniflare(v4Options({host:'127.0.0.1',https:true,modules:true,script:bundle.outputFiles[0].text,
  compatibilityDate:'2026-08-06',bindings:{ALLOW_LOCAL:'1'},d1Databases:['DB'],r2Buckets:['FILES'],
  durableObjects:{REVIEW_ROOMS:'ReviewRoom'},serviceBindings:{ASSETS:request=>{
    const url=new URL(request.url);
    const path=resolve(root,url.pathname==='/'||url.pathname.startsWith('/projects/')?'index.html':'.'+url.pathname);
    if(!path.startsWith(root+sep))return new Response(null,{status:404});
    const type={'.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.html':'text/html','.json':'application/json','.svg':'image/svg+xml','.webp':'image/webp'};
    try{return new Response(readFileSync(path),{headers:{'Content-Type':type[extname(path)]||'application/octet-stream'}});}
    catch{return new Response(null,{status:404});}
  }}}));
const root=resolve(process.argv[2]||'dist');
const errors=[];
let browser;
try{
 const origin=(await mf.ready).origin;
 const db=await mf.getD1Database('DB'),bucket=await mf.getR2Bucket('FILES');
 const split=String.raw`import sqlite3,json,sys
q=''
parts=[]
for line in sys.stdin:
    q+=line
    if sqlite3.complete_statement(q):
        parts.append(q)
        q=''
print(json.dumps(parts))`;
 const input=readdirSync('migrations').filter(f=>f.endsWith('.sql')).sort().map(f=>readFileSync(join('migrations',f),'utf8')).join('\n');
 const statements=JSON.parse(execFileSync('python',['-c',split],{input,encoding:'utf8'}));
 for(const sql of statements)await db.prepare(sql).run();
 const sessions={};
 for(const actor of ['owner','peer','recipient']){
   const key=crypto.randomUUID().replaceAll('-','').repeat(2);
   sessions[actor]=key;
   await db.prepare('INSERT INTO accounts VALUES(?,?,?,?,9999999999)').bind(actor,process.env.MGL_MENTIONS_RELEASE==='1'&&actor==='peer'?'Бат':actor,actor==='owner'?'reviewer':'employee',actor).run();
   await db.prepare('INSERT INTO sessions VALUES(?,?,9999999999,0)').bind(await digest(key),actor).run();
 }
 const source=drawing();
 await bucket.put('source.pdf',source);
 await db.prepare('INSERT INTO documents VALUES(?,?,?)').bind(doc,'Reaction smoke','owner').run();
 for(const actor in sessions)await db.prepare('INSERT INTO members VALUES(?,?)').bind(doc,actor).run();
 await db.prepare("INSERT INTO assets VALUES('source.pdf','owner',?,1,'2026-12-14')").bind(source.length).run();
 await db.prepare("INSERT INTO revisions VALUES(?,?,'owner','source.pdf','hash',1,'2026-12-14')").bind(revision,doc).run();
 await db.prepare('INSERT INTO review_prepared_pages(revision,page,width,height,scale) VALUES(?,1,600,800,1)').bind(revision).run();
 await db.prepare("UPDATE review_preview_jobs SET state='ready'").run();
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64');
 for(const kind of ['fit','thumb'])await bucket.put('revisions/'+revision+'/prepared-v1/1/'+kind+'.png',png);
 browser=await chromium.launch({channel:process.env.PLAYWRIGHT_BROWSER_CHANNEL||'msedge'});
 if(process.env.MGL_SCREENSHOT_RELEASE==='1'){
   // Green above the arrow midpoint becomes green on the right after a clockwise turn.
   const canvasPage=await browser.newPage();
   const pattern=await canvasPage.evaluate(()=>{
     const canvas=document.createElement('canvas');
     canvas.width=60;canvas.height=80;
     const ctx=canvas.getContext('2d');
     ctx.fillStyle='white';ctx.fillRect(0,0,60,80);
     ctx.fillStyle='#00bf40';ctx.fillRect(0,0,60,36);
     return canvas.toDataURL().split(',')[1];
   });
   await canvasPage.close();
   await bucket.put('revisions/'+revision+'/prepared-v1/1/fit.png',Buffer.from(pattern,'base64'));
 }
 async function open(actor,path='/projects/'+doc){
   const ctx=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width:1440,height:900}});
   await ctx.addCookies([{name:'__Host-mgl_review',value:sessions[actor],url:origin,secure:true,httpOnly:true}]);
   const page=await ctx.newPage();
   page.on('console',m=>{if(m.type()==='error')console.error(m.text().slice(0,240));});
   page.on('websocket',ws=>{console.log('connecting',ws.url());ws.on('socketerror',e=>console.log('socket error',e));});
   page.setDefaultTimeout(8000);
   page.on('pageerror',e=>{errors.push(e.message);console.error(e);});
   page.on('response',async r=>{
    if(r.status()>=400)console.error(r.status(),r.url(),(await r.text().catch(()=>'')).slice(0,160));
   });
   page.on('websocket',ws=>ws.on('framereceived',({payload})=>{if(String(payload).includes('UNSENT'))errors.push('draft leak');}));
   await page.goto(origin+path);
   await page.locator('#overlay').waitFor();
   await page.locator('#liveState[data-state="Live"]').waitFor({state:'attached'});
   return page;
 }
 const owner=await open('owner'),peer=await open('peer');
 await owner.selectOption('#markupMode','separate');
 await peer.selectOption('#markupMode','separate');
 await peer.locator('.remote-cursor').waitFor();
 const anotherTab=await open('owner');
 await peer.waitForFunction(()=>document.querySelectorAll('.remote-cursor').length===2);
 await peer.locator('#liveState').click();
 await peer.locator('#onlineList button:enabled').waitFor();
 assert.equal(await peer.innerText('#onlineCount'),'2');
 assert.equal(await peer.locator('#onlineList button').count(),1);
 assert.match(await peer.innerText('#onlineList'),/You/);
 await anotherTab.close();
 await peer.waitForFunction(()=>document.querySelectorAll('.remote-cursor').length===1);
 await owner.locator('#plus').click();
 const level=await owner.innerText('#zoomLevel');
 await peer.locator('#onlineList button',{hasText:'owner'}).click();
 await peer.waitForFunction(value=>document.querySelector('#zoomLevel').innerText===value,level);
 await owner.locator('#plus').click();
 await peer.waitForFunction(value=>document.querySelector('#zoomLevel').innerText===value,await owner.innerText('#zoomLevel'));
 await peer.keyboard.press('Escape');
 await peer.locator('#stopFollowing').waitFor({state:'hidden'});
 await owner.locator('#fit').click();
 await peer.locator('#fit').click();
 console.log('PASS two accounts, three connections, online menu and follow zoom');
 await owner.locator('[data-tool="arrow"]').click();
 const b=await owner.locator('#overlay').boundingBox();
 await owner.mouse.move(b.x+b.width*.2,b.y+b.height*.3);
 await owner.mouse.down();
 const start=Date.now();
 await owner.mouse.move(b.x+b.width*.68,b.y+b.height*.52);
 await peer.locator('.remote-sketch path').first().waitFor({state:'attached'});
 console.log('Draft visible during drag (ms)',Date.now()-start);
 await owner.mouse.up();
 await owner.locator('#instruction').fill('UNSENT');
 await owner.waitForTimeout(250);
 await peer.locator('.remote-sketch').waitFor();
 assert.equal(await owner.locator('#stage .draft-status').textContent(),'Not published');
 assert.match(await owner.locator('#draftHint').textContent(),/live preview/);
 assert.equal(await peer.locator('#stage .draft-status,#overlay [data-issue]').count(),0);
 assert.match(await peer.locator('#overlay .remote-cursor').textContent(),/Draft/);
 await owner.locator('#cancelDraft').click();
 assert.equal(await owner.locator('#stage .draft-status').count(),0);
 await peer.locator('.remote-sketch').waitFor({state:'detached'});
 await owner.locator('[data-tool="arrow"]').click();
 await owner.mouse.move(b.x+b.width*.3,b.y+b.height*.4);
 await owner.mouse.down();
 await owner.mouse.move(b.x+b.width*.7,b.y+b.height*.5);
 await owner.mouse.up();
 await owner.locator('#instruction').fill('Check door');
 await pickAssignee(owner,'peer');
 assert.match(await owner.locator('#draftHint').textContent(),/Assign correction/);
 await owner.locator('#assignSubmit').click();
 await peer.locator('#overlay [data-issue]').waitFor();
 assert.equal(await peer.locator('#overlay .correction-number').textContent(),'01');
 assert.equal(await owner.locator('#issueList .correction-ref').textContent(),'01');
 assert.equal(await owner.locator('#stage .draft-status').count(),0);
 await peer.locator('.remote-sketch').waitFor({state:'detached'});
 await peer.locator('#issueList button.issue',{hasText:'Check door'}).click();
 await peer.getByRole('button',{name:'Edit markup',exact:true}).click();
 assert.equal(await peer.locator('#instruction').inputValue(),'Check door');
 await peer.locator('#stage .markup-trash').waitFor({state:'hidden'});
 assert(await peer.getByRole('button',{name:'Assigned to'}).isDisabled());
 assert.equal(await peer.locator('#assigneeValue').textContent(),process.env.MGL_MENTIONS_RELEASE==='1'?'Бат':'peer');
 assert.equal(await peer.locator('#priority').isVisible(),false);
 await peer.locator('#instruction').fill('Check door clearance');
 assert.equal(await peer.locator('#stage .draft-status').textContent(),'Unsaved edit');
 assert.equal(await owner.locator('#stage .draft-status').count(),0);
 await peer.getByRole('button',{name:'Save markup',exact:true}).click();
 await owner.locator('#issueList .issue-title',{hasText:'Check door clearance'}).waitFor({state:'attached'});
 await peer.locator('#detail').getByRole('heading',{name:'Check door clearance'}).waitFor();
 await peer.goto(origin+'/projects/'+doc);
 await peer.locator('#liveState[data-state="Live"]').waitFor({state:'attached'});
 console.log('PASS assignee edits the assigned markup and the reviewer sees the saved comment live');
 const pick=async(page,selector,emoji,q)=>{
   await page.locator(selector+' .reaction-add').click();
   if(q)await page.locator('.emoji-picker input').fill(q);
   await page.locator((q?'.emoji-results':'.emoji-picker')+' [data-emoji="'+emoji+'"]').first().click();
 };
 assert.equal(await owner.locator('.pdf-reactions').count(),0);
 if(await owner.locator('#issueList button').first().isVisible())await owner.locator('#issueList button').first().click();
 if(process.env.MGL_SCREENSHOT_RELEASE==='1'){
   const {screenshotReply}=await import('./screenshot-smoke.mjs');
   await peer.locator('#issueList button.issue',{hasText:'Check door clearance'}).click();
   const rotate=async()=>{
     await owner.locator('#rotate').click();
     await owner.waitForFunction(()=>!document.querySelector('#sheetFrame.turning-sheets'));
   };
   await rotate();
   await screenshotReply(owner,peer,{caption:'@recipient Check this area'});
   await peer.reload();
   await peer.locator('#detail .correction-message .screenshot-preview img').waitFor();
   await peer.goto(origin+'/projects/'+doc);
   await peer.locator('#liveState[data-state="Live"]').waitFor({state:'attached'});
   for(let n=0;n<3;n++)await rotate();
 }
 if(process.env.MGL_MENTIONS_RELEASE==='1'){
   const editor=owner.locator('#detail .correction-compose textarea');
   await editor.fill('🚪 @Ба');
   await owner.locator('#detail .mention-menu [role=option]',{hasText:'Бат'}).waitFor();
   await editor.press('Enter');
   assert.equal(await editor.inputValue(),'🚪 @Бат ');
   await owner.keyboard.insertText('шалгана уу, @Бат.');
   await editor.press('Enter');
   await owner.locator('#detail .mention-tag').nth(1).waitFor();
   await peer.locator('#inbox').click();
   const card=peer.locator('.notification-card',{hasText:'Таныг хэлэлцүүлэгт дуудлаа'});
   await card.getByText('🚪 @Бат шалгана уу, @Бат.').waitFor();
   assert.equal(await card.count(),1);
   await card.getByRole('button',{name:'Зурвас нээх'}).click();
   await peer.locator('#detail .mentioned-message .mention-tag').nth(1).waitFor();
   assert.equal(await db.prepare("SELECT count(*) AS n FROM comment_mentions WHERE recipient='peer' AND seen=1").first('n'),1);
   if(process.env.MGL_COMMENT_CHANGES_RELEASE==='1'){
     const sent=owner.locator('#detail [data-comment]',{hasText:'🚪 @Бат'});
     const received=peer.locator('#detail [data-comment]',{hasText:'🚪 @Бат'});
     await received.waitFor();
     assert.equal(await received.locator('button').count(),0);
     await editor.fill('Keep this draft');
     const dialog=owner.locator('.comment-dialog');
     await sent.getByRole('button',{name:'Edit comment'}).click();
     assert.equal(await dialog.locator('textarea').inputValue(),'🚪 @Бат шалгана уу, @Бат.');
     await dialog.locator('textarea').fill('  ');
     await dialog.getByText('Save',{exact:true}).click();
     await dialog.getByRole('alert').waitFor();
     await dialog.getByText('Cancel',{exact:true}).click();
     await sent.getByRole('button',{name:'Edit comment'}).click();
     await dialog.locator('textarea').fill('🚪 @Бат шинэ мөр\nЗассан тайлбар');
     await dialog.getByText('Save',{exact:true}).click();
     await received.getByText('Edited',{exact:true}).waitFor();
     assert.equal(await received.locator('p').textContent(),'🚪 @Бат шинэ мөр\nЗассан тайлбар');
     assert.equal(await received.locator('.mention-tag').count(),1);
     assert.equal(await editor.inputValue(),'Keep this draft');
     assert.equal(await db.prepare("SELECT count(*) AS n FROM comment_mentions WHERE recipient='peer' AND seen=1").first('n'),1);
     await sent.getByRole('button',{name:'Delete comment'}).click();
     await dialog.getByText('Cancel',{exact:true}).click();
     await sent.getByRole('button',{name:'Delete comment'}).click();
     await dialog.getByText('Delete',{exact:true}).click();
     await received.waitFor({state:'detached'});
     await sent.waitFor({state:'detached'});
     assert.equal(await db.prepare("SELECT count(*) AS n FROM comment_mentions WHERE recipient='peer'").first('n'),0);
     assert.equal(await editor.inputValue(),'Keep this draft');
     await editor.fill('');
     await peer.setViewportSize({width:390,height:800});
     await peer.locator('#myWork').click();
     await peer.locator('#workItems .work-item').first().click();
     const work=peer.locator('#workDetail'),own=work.locator('[data-comment]',{hasText:'Хариулт'});
     const compose=work.locator('.correction-compose textarea');
     await compose.fill('Хариулт');
     await compose.press('Enter');
     await own.getByRole('button',{name:'Edit comment'}).click();
     const modal=peer.locator('.comment-dialog');
     assert(await modal.evaluate(d=>d.scrollWidth<=d.clientWidth));
     await modal.locator('textarea').fill('Хариулт өөрчлөгдлөө');
     await modal.getByText('Save',{exact:true}).click();
     const updated=owner.locator('#detail [data-comment]',{hasText:'Хариулт өөрчлөгдлөө'});
     await updated.waitFor();
     assert.equal(await updated.locator('.comment-actions').count(),0);
     await own.getByRole('button',{name:'Delete comment'}).click();
     await modal.getByText('Delete',{exact:true}).click();
     await own.waitFor({state:'detached'});
     await updated.waitFor({state:'detached'});
     await peer.keyboard.press('Escape');
     await peer.setViewportSize({width:1440,height:900});
     console.log('PASS live author-only comment edits and deletion in Corrections and 390px My work, cancel, draft, mention and receipt');
   }
   // The notification zooms to the issue. Start the next scenario on the whole sheet.
   await peer.goto(origin+'/projects/'+doc);
   await peer.locator('#liveState[data-state="Live"]').waitFor({state:'attached'});
   console.log('PASS Cyrillic mention, keyboard selection, repeated name, one read receipt and direct message focus');
 }
 await pick(owner,'.markup-reactions','👩🏽‍💻','technologist');
 await peer.locator('.reaction-badge').waitFor();
 assert((await peer.locator('.reaction-badge').textContent()).includes('👩🏽‍💻'));
 await peer.reload();
 await peer.locator('.reaction-badge').waitFor();
 assert.equal(await peer.locator('#overlay .correction-number').textContent(),'01');
 await peer.locator('#moreTools').click();
 await peer.locator('#findTool').fill('emoji');
 await peer.locator('#toolGroups [data-shortcut=emoji]').click();
 await peer.locator('.emoji-picker [data-emoji="❤️"]').first().click();
 const sheet=await peer.locator('#overlay').boundingBox();
 await peer.mouse.move(sheet.x+sheet.width*.3,sheet.y+sheet.height*.6);
 await peer.mouse.down();
 await peer.mouse.move(sheet.x+sheet.width*.28,sheet.y+sheet.height*.69);
 await owner.locator('.remote-sketch.emoji-pin').waitFor();
 await peer.mouse.up();
 await peer.locator('#instruction:focus').waitFor();
 assert.equal(await peer.locator('#stage .draft-status').textContent(),'Not published');
 await peer.locator('#instruction').fill('UNSENT');
 await peer.waitForTimeout(250);
 await peer.locator('#instruction').fill('Сайн шийдэл');
 await peer.locator('#assignSubmit').click();
 const saved=owner.locator('#overlay .emoji-pin[data-issue]');
 await saved.waitFor();
 await peer.locator('#stage .draft-status').waitFor({state:'detached'});
 await owner.locator('.remote-sketch.emoji-pin').waitFor({state:'detached'});
 assert.equal(await saved.locator('title').textContent(),'❤️ Сайн шийдэл');
 const first=await db.prepare('SELECT shape,author,instruction FROM shared_markups WHERE instruction=?').bind('Сайн шийдэл').first();
 const pin=JSON.parse(first.shape);
 assert.equal(first.author,'peer');
 assert.equal(pin.label,'❤️');
 assert(Math.abs(pin.points[0].x-.28)<.004&&Math.abs(pin.points[0].y-.69)<.004);
 assert.equal((await db.prepare("SELECT count(*) AS n FROM review_reactions WHERE target=''").first()).n,0);
 if(process.env.STAMP_SCREENSHOT)await owner.screenshot({path:process.env.STAMP_SCREENSHOT});
 await owner.getByRole('button',{name:'Layers',exact:true}).click();
 await owner.evaluate(()=>{
   window.print=()=>{
     const canvas=document.createElement('canvas');
     canvas.width=600;canvas.height=800;
     const ctx=canvas.getContext('2d');
     ctx.drawImage(document.querySelector('.layer-print img'),0,0,600,800);
     window.stampSample=Array.from(ctx.getImageData(168,552,1,1).data);
   };
 });
 await owner.locator('#layerOutput button').first().click();
 await owner.waitForFunction(()=>window.stampSample);
 const pixel=await owner.evaluate(()=>window.stampSample);
 assert(pixel[0]>180&&pixel[1]<140&&pixel[2]<140,JSON.stringify(pixel));
 await owner.getByRole('button',{name:'Layers',exact:true}).click();
 await peer.reload();
 await peer.locator('[data-tool="select"]').click();
 await peer.locator('#overlay .emoji-pin[data-issue] circle').click({force:true});
 await peer.getByRole('button',{name:'Edit markup',exact:true}).click();
 await peer.locator('.change-emoji').click();
 await peer.locator('.emoji-picker input').fill('angry face');
 await peer.locator('.emoji-results [data-emoji="😠"]').click();
 await peer.locator('#instruction').fill('Хэмжээг шалгаарай');
 await peer.locator('#assignSubmit').click();
 await saved.locator('title',{hasText:'😠 Хэмжээг шалгаарай'}).waitFor({state:'attached'});
 await owner.locator('[data-tool="select"]').click();
 await saved.locator('circle').first().click({force:true});
 await owner.getByRole('heading',{name:/Хэмжээг шалгаарай/}).waitFor();
 assert.equal(await owner.locator('#stage .markup-trash').count(),0);
 const trash=peer.locator('#stage .markup-trash');
 await trash.click();
 await peer.locator('#deleteMarkupDialog [data-close]').click();
 assert.equal(await saved.count(),1);
 await trash.click();
 await peer.locator('#deleteMarkupForm button[type=submit]').click();
 await saved.waitFor({state:'detached'});
 await peer.locator('#deleteMarkupDialog').waitFor({state:'hidden'});
 await trash.waitFor({state:'hidden'});
 await peer.reload();
 await peer.locator('#liveState[data-state="Live"]').waitFor({state:'attached'});
 await peer.locator('#overlay [data-issue]').waitFor();
 assert.equal(await peer.locator('.emoji-pin[data-issue]').count(),0);
 console.log('PASS pin placement, draft privacy, live note, creator edit, emoji replacement, reload');
 if(await peer.locator('[data-tool="arrow"]').isVisible()){
   await peer.locator('[data-tool="arrow"]').click();
   const box=await peer.locator('#overlay').boundingBox();
   await peer.mouse.move(box.x+box.width*.22,box.y+box.height*.2);
   await peer.mouse.down();
   await peer.mouse.move(box.x+box.width*.7,box.y+box.height*.24);
   await owner.locator('.remote-sketch[data-kind=arrow]').waitFor();
   await peer.mouse.up();
   await peer.locator('#assignSubmit').click();
   await pick(peer,'.markup-reactions','😠');
   await owner.locator('.reaction-badge').nth(1).waitFor();
   console.log('PASS live employee drawing and creator reaction on standalone markup');
 }
 await peer.setViewportSize({width:320,height:660});
 await peer.locator('.place-emoji').click();
 await peer.locator('.emoji-results button').first().waitFor();
 await peer.locator('.emoji-results .illustrated').first().waitFor();
 await peer.evaluate(async()=>{const img=new Image();img.src='/static/reaction-emoji-0.webp';await img.decode();});
 if(process.env.REACTION_SCREENSHOT)await peer.screenshot({path:process.env.REACTION_SCREENSHOT});
 assert(await peer.locator('.emoji-picker').evaluate(d=>d.scrollWidth<=d.clientWidth+1));
 await peer.locator('.emoji-picker select').selectOption('9');
 await peer.locator('.emoji-picker input').fill('mongolia');
 await peer.locator('.emoji-results [data-emoji="🇲🇳"]').click();
 await peer.locator('#stopPath').click();
 assert.equal(await peer.locator('.draft-shape.emoji-pin').count(),0);
 if(process.env.MGL_SHEET_REVIEWS_RELEASE==='1'){
   await peer.click('#sheetReview');
   await peer.click('#reviewStart');
   await peer.locator('#stage[data-review=reviewing]').waitFor();
   await owner.click('#sheetReview');
   await owner.locator('#stage[data-review=reviewing]').waitFor();
   await peer.fill('#reviewNote','Хэмжээс');
   await peer.click('#reviewIssues');
   await owner.locator('#stage[data-review=issues]').waitFor();
   assert.match(await owner.innerText('#reviewBy'),/Хэмжээс/);
   await peer.click('#sheetReview');
   await owner.click('#reviewStart');
   const synced=peer.waitForResponse(r=>r.url().endsWith('/reviews') && r.request().method()==='GET' &&
     r.status()===200 && r.json().then(rows=>rows[0]?.status==='clear'));
   await owner.click('#reviewClear');
   await synced;
   assert.equal(await peer.locator('.sheet-stage[data-review], #pageList [data-review]').count(),0);
   await peer.click('#sheetReview');
   await peer.locator('#stage[data-review=clear]').waitFor();
   await peer.click('#openReviewers');
   await peer.locator('#reviewersList tr').nth(1).waitFor();
   assert.match(await peer.innerText('#reviewersList tr:first-child'),/owner/);
   await peer.keyboard.press('Escape');
   await peer.reload();
   await peer.locator('#stage .prepared-sheet').waitFor();
   assert.equal(await peer.locator('.sheet-stage[data-review]').count(),0);
   await peer.click('#sheetReview');
   await peer.locator('#stage[data-review=clear]').waitFor();
   assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM sheet_reviews').first()).n,4);
   console.log('PASS sheet review through local D1, R2 and room signals, reviewer totals and reload');
 }
 await peer.setViewportSize({width:1440,height:900});
 await peer.goto(origin+'/projects/'+doc);
 await peer.locator('[data-tool="cloud"]:enabled').waitFor();
 await peer.locator('[data-tool="cloud"]').click();
 const area=await peer.locator('#overlay').boundingBox();
 await peer.mouse.move(area.x+area.width*.25,area.y+area.height*.3);
 await peer.mouse.down();
 await peer.mouse.move(area.x+area.width*.45,area.y+area.height*.44);
 await peer.mouse.up();
 await peer.locator('#instruction').fill('Shared drawing correction');
 const options=await openAssigneePicker(peer);
 const people=await options.evaluateAll(list=>list.map(option=>option.dataset.assigneeId));
 assert.deepEqual(people,['recipient']);
 await pickAssignee(peer,'recipient');
 const created=peer.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith(`/api/documents/${doc}/issues`));
 await peer.getByRole('button',{name:'Assign correction',exact:true}).click();
 const response=await created;
 assert.equal(response.status(),200,await response.text());
 const shared=await response.json();
 assert.deepEqual([shared.assignee,shared.reviewer,shared.history[0].actor,shared.shape.kind],['recipient','owner','peer','cloud']);
 const caption='#overlay [data-issue="'+shared.id+'"] .cloud-comment';
 await peer.locator(caption,{hasText:'Shared drawing correction'}).waitFor();
 await peer.locator('#reviewBack').click();
 await peer.getByRole('button',{name:'My markups',exact:true}).click();
 await peer.locator('#issueList .issue-title',{hasText:'Shared drawing correction'}).waitFor();
 const recipient=await open('recipient','/?issue='+shared.id);
 await recipient.locator(caption,{hasText:'Shared drawing correction'}).waitFor();
 await recipient.getByRole('button',{name:'Edit markup',exact:true}).click();
 await recipient.locator('#instruction').fill('Shared drawing correction edited');
 assert.equal(await recipient.locator('#overlay .draft-shape .cloud-comment').getAttribute('aria-label'),'Shared drawing correction edited');
 assert.equal(await recipient.locator(caption).count(),0);
 assert.equal(await peer.locator(caption).getAttribute('aria-label'),'Shared drawing correction');
 await recipient.getByRole('button',{name:'Save markup',exact:true}).click();
 await peer.locator('#issueList .issue-title',{hasText:'Shared drawing correction edited'}).waitFor();
 await peer.locator(caption,{hasText:'edited'}).waitFor();
 await recipient.locator(caption,{hasText:'edited'}).waitFor();
 console.log('PASS cloud comments on both sheets, draft privacy and live replacement after save');
 console.log('PASS non-owner sees Add people, assigns a revision cloud, and receives the assignee edit live in My markups');
 if(process.env.MGL_SCALE_RELEASE==='1'){
   await peer.click('#moreTools');
   await peer.click('[data-tool="dimension"]');
   await peer.selectOption('#scaleUnit','m');
   await peer.selectOption('#scalePrecision','3');
   await peer.check('#scaleSeparate');
   await peer.fill('#scaleLengthY','50');
   await peer.click('#scaleApply');
   const box=await peer.locator('#overlay').boundingBox();
   await peer.mouse.click(box.x+box.width*.31,box.y+box.height*.4);
   await peer.mouse.click(box.x+box.width*.31,box.y+box.height*.7);
   const expected=await peer.locator('#overlay .draft-shape[data-kind=dimension] text').textContent();
   assert.match(expected,/^4\.2\d\d m$/);
   await peer.fill('#instruction','Vertical dimension');
   const saved=peer.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/markups'));
   await peer.click('#assignSubmit');
   const {shape}=await (await saved).json();
   assert.deepEqual([shape.unit,shape.precision,shape.scaleY/shape.scale],['m',3,.5]);
   await recipient.reload();
   const mark=recipient.locator('#overlay [data-kind=dimension] text');
   assert.equal(await mark.textContent(),expected);
   assert.equal(await recipient.textContent('#scaleStatus'),'Set scale');
   console.log('PASS packaged Worker preserved a two-axis dimension for a second account without a local scale',expected);
 }
 if(process.env.MGL_CHAT_DRAFTS_RELEASE==='1'){
   // Finish the previous shared sketch before checking private previews.
   // Saved markup and presence updates arrive over separate requests.
   await recipient.locator('#overlay .remote-sketch').waitFor({state:'detached'});
   const assignFinding=process.env.MGL_CHAT_ASSIGNEES_RELEASE==='1';
   const count=async()=>Number((await db.prepare('SELECT count(*) AS n FROM shared_markups').first()).n);
   const before=await count();
   const writes=[];
   peer.on('request',request=>{if(request.method()==='POST')writes.push(new URL(request.url()).pathname);});
   await peer.click('#chatReviewButton');
   await peer.click('#chatResults');
   const finding={sheet:1,cell:'B2',issue:'Door tag',evidence:'D-02',fix:'Check schedule',tool:'cloud',box:[140,160,230,200]};
   await peer.fill('#chatReply',JSON.stringify({review:'DDDDAAAA',findings:[finding,
     {...finding,cell:'F7',issue:'UNSENT'},
     ...(assignFinding?[{...finding,cell:'C3',issue:'Verify clearance'}]:[])]}));
   await peer.click('#chatParse');
   await peer.getByRole('button',{name:'Use this drawing revision'}).click();
   await peer.locator('#chatPreview:not([inert])').waitFor();
   assert.equal(await peer.locator('.chat-mark').count(),assignFinding?3:2);
   assert.equal(await recipient.locator('.chat-mark, .remote-sketch').count(),0);
   const proposed=await peer.locator('.chat-mark.current .cloud-outline').getAttribute('d');
   assert.equal(await count(),before);
   assert.deepEqual(writes,[]);
   const saved=peer.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/markups'));
   await peer.locator('#chatFindings article.current .finding-accept').click();
   const result=await saved;
   assert.equal(result.status(),200,await result.text());
   const pin=await result.json();
   assert.deepEqual([pin.status,pin.author,pin.revision_id,pin.page,pin.shape,pin.instruction],
     ['markup','peer',revision,1,{kind:'cloud',points:[{x:.14,y:.16},{x:.23,y:.2}]},'ChatGPT · B2 · Door tag\nD-02\nCheck schedule']);
   const selector='#overlay [data-issue="'+pin.id+'"]';
   await recipient.locator(selector).waitFor();
   assert.equal(await count(),before+1);
   assert.deepEqual(writes,['/api/documents/'+doc+'/markups']);
   assert.equal(await recipient.locator(selector+' .cloud-outline').getAttribute('d'),proposed);
   assert.equal(await peer.locator('.chat-mark').count(),assignFinding?2:1);
   assert.equal(await recipient.locator('.chat-mark, .remote-sketch').count(),0);
   await peer.reload();
   await peer.locator('#chatPreview:not([inert])').waitFor();
   await peer.locator(selector).waitFor();
   assert.equal(await peer.locator('.chat-mark').count(),assignFinding?2:1);
   assert.equal(await peer.locator('.chat-mark[data-finding="1"]').count(),0);
   assert.equal(await recipient.locator('.chat-mark, .remote-sketch').count(),0);
   assert.deepEqual(writes,['/api/documents/'+doc+'/markups']);
   await recipient.reload();
   await recipient.locator(selector).waitFor();
   console.log('PASS only the accepted ChatGPT cloud saved to D1, same path live and after reload in the second account');
   if(assignFinding){
     const card=peer.locator('#chatFindings article[data-finding="3"]');
     await card.getByRole('button',{name:'Add people for draft 3'}).click();
     await card.getByRole('combobox',{name:'Search people'}).fill('recipient');
     await card.getByRole('option',{name:'recipient',exact:true}).click();
     const assigned=peer.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/issues'));
     await card.getByRole('button',{name:'Assign',exact:true}).click();
     const response=await assigned;
     assert.equal(response.status(),200,await response.text());
     const correction=await response.json();
     assert.deepEqual([correction.status,correction.assignee,correction.reviewer,correction.history[0].actor,
       correction.revision_id,correction.page,correction.shape.kind],['open','recipient','owner','peer',revision,1,'cloud']);
     await recipient.locator('#overlay [data-issue="'+correction.id+'"]').waitFor();
     assert.equal(await count(),before+1);
     assert.equal(await peer.locator('.chat-mark').count(),1);
     assert.deepEqual(writes,['/api/documents/'+doc+'/markups','/api/documents/'+doc+'/issues']);
     await peer.reload();
     await peer.locator('#chatPreview:not([inert])').waitFor();
     assert.equal(await peer.locator('.chat-mark').count(),1);
     assert.equal(await peer.locator('.chat-mark[data-finding="2"]').count(),1);
     assert.deepEqual(writes,['/api/documents/'+doc+'/markups','/api/documents/'+doc+'/issues']);
     console.log('PASS ChatGPT finding assigned through D1 by a drawing member and received live by its assignee');
   }
 }
 assert.deepEqual(errors,[]);
 console.log('PASS live draft, cancellation, assignment, sheet emojis and markup reactions, 320px flag search');
}finally{
 await browser?.close();
 await mf.dispose();
}
