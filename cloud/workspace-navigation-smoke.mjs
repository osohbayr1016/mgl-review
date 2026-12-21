// Edge exercises the catalog and drawing using only synthetic API responses.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve,extname,sep} from 'node:path';
import {chromium} from 'playwright';
import {PDFDocument} from 'pdf-lib';
import {openAssigneePicker,pickAssignee} from './assignee-picker-test.mjs';

const root=resolve(process.argv[2]||'dist'),live=process.argv.includes('--live');
const origin='https://mgl-review.pages.dev';
const me={id:'user',name:'Test Reviewer',role:'reviewer',projects:{'mgl:1':['user','peer','double','other','single','e','yo','o','u','ue']},projectNames:{'mgl:1':'Central Office'}};
const employees=[me,{id:'peer',name:'Бат Өсөхбаяр',role:'employee'},
 {id:'double',name:'Ням Бат Эрдэнэ',role:'employee'}, {id:'other',name:'Наран Бат Эрдэнэ',role:'employee'},
 {id:'single',name:'Дөлгөөн',role:'employee',correctionOnly:true,management:true},
 {id:'yo',name:'Амар Ёндон',role:'employee'}, {id:'e',name:'Цэнд Есүгэн',role:'reviewer',management:true},
 {id:'o',name:'Уран Оргил',role:'employee'}, {id:'u',name:'Ядам Уянга',role:'employee'}, {id:'ue',name:'Амар Үйлст',role:'employee'},
 {id:'outside',name:'Цэнд Өсөхбаяр',role:'employee',management:true}];
const revision='b'.repeat(32),owned={version:1,owner:me.id,erp_project:'mgl:1'};
const folders=[{...owned,id:'f'.repeat(32),title:'Architecture'}];
const documents=['Floor plans','Ceiling details','Electrical layout','Mechanical plans','Sections and elevations'].map((title,i)=>({
  ...owned,id:String(i+1).repeat(32),title,pdf_version:2,review:{total:3,clear:[1,3,0,0,0][i],issues:i===0?1:0,reviewing:i===2?1:0}
}));
documents.push({...owned,id:'6'.repeat(32),title:'Төлөвлөлт',folder_id:folders[0].id,
 pdf_version:1,review:{total:3,clear:1,issues:2,reviewing:0}});
const pdf=await PDFDocument.create();
for(let i=1;i<=3;i++)pdf.addPage([800,600]).drawText('A-10'+i,{x:380,y:300,size:18});
const bytes=Buffer.from(await pdf.save());
const workspace={revision,manifest:{total_pages:3,preparation_state:'ready',prepared_pages:[1,2,3].map(n=>[n,800,600,1]),bytes:bytes.length},
 members:['user','peer'],revisions:[{id:revision},{id:'a'.repeat(32)}],issues:[],seq:0};
const browser=await chromium.launch({channel:process.env.PLAYWRIGHT_BROWSER_CHANNEL||'msedge'});
try{
 const page=await browser.newPage({serviceWorkers:'block',hasTouch:true});
 page.setDefaultTimeout(6000);
 const errors=[],writes=[];
 page.on('pageerror',e=>errors.push(e.message));
 const image=await page.evaluate(()=>{
   const canvas=document.createElement('canvas');
   canvas.width=800;canvas.height=600;
   const ctx=canvas.getContext('2d');
   ctx.fillStyle='white';ctx.fillRect(0,0,800,600);
   ctx.strokeStyle='#132f49';ctx.lineWidth=3;ctx.strokeRect(30,30,740,540);
   ctx.fillStyle='#132f49';ctx.font='bold 25px sans-serif';ctx.fillText('A-101    Ground floor',60,85);
   return canvas.toDataURL().split(',')[1];
 });
 const self={connection:'current',actor:me.id,name:me.name,revision,page:1};
 const peer={connection:'other',actor:'peer',name:employees[1].name,revision,page:2,rotation:90,zoom:3,cx:.47,cy:.55,x:.45,y:.54};
 let room;
 const presence=(...others)=>room.send(JSON.stringify({type:'presence',people:[self,...others]}));
 await page.routeWebSocket('**/*',ws=>{
   room=ws;
   ws.send(JSON.stringify({type:'hello',connection:self.connection}));
   presence(peer);
 });
 await page.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url()),path=url.pathname;
   if(url.origin!==origin)return route.abort();
   if(req.method()!=='GET'){writes.push(path);return route.abort();}
   if(path==='/api/bootstrap')return route.fulfill({json:{me,employees,folders,documents,workspace,documentId:documents[0].id,live:true}});
   if(path.endsWith('/manifest'))return route.fulfill({json:workspace.manifest});
   if(path.endsWith('/original')){
     const range=/^bytes=(\d+)-(\d+)$/.exec(req.headers().range);
     if(!range)return route.abort();
     const start=Number(range[1]),end=Number(range[2]);
     return route.fulfill({status:206,contentType:'application/pdf',body:bytes.subarray(start,end+1),
       headers:{'Content-Range':`bytes ${start}-${end}/${bytes.length}`}});
   }
   if(path.includes('/prepared/'))return route.fulfill({contentType:'image/png',body:Buffer.from(image,'base64')});
   if(path.startsWith('/api/'))return route.fulfill({json:path.endsWith('/changes')?{events:[],to:0}:[]});
   if(live)return route.continue();
   const file=resolve(root,path.startsWith('/static/')?'.'+path:'index.html');
   if(!file.startsWith(root+sep))return route.abort();
   const types={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.svg':'image/svg+xml'};
   const body=await readFile(file).catch(()=>null);
   if(!body)return route.fulfill({status:404});
   return route.fulfill({body,contentType:types[extname(file)]||'application/octet-stream'});
 });
 const shot=async name=>{
   if(process.env.MGL_REVIEW_SHOTS)await page.screenshot({path:resolve(process.env.MGL_REVIEW_SHOTS,name+'.png'),animations:'disabled'});
 };
 const ui=id=>page.locator('#'+id);
 const bounds=async width=>{
   const {bottom,rail,top,height,overflow}=await page.evaluate(()=>{
     const rect=s=>document.querySelector(s).getBoundingClientRect();
     const overflow=['html','#app .app-header','#catalog','#reviewBody','.viewer-bar'].filter(selector=>{
       const el=document.querySelector(selector);
       return el.clientWidth&&el.scrollWidth>el.clientWidth+1;
     });
     const {bottom,height}=rect('#viewport');
     return {bottom,height,rail:rect('.tool-rail').bottom,top:rect('.viewer-bar').top,overflow};
   });
   assert.deepEqual(overflow,[],width+' px horizontal overflow in '+overflow);
   assert.ok(height>0 && Math.max(bottom,rail)<=top+1,JSON.stringify({width,bottom,height,rail,top}));
   return Math.round(height);
 };
 for(const [width,height] of [[1366,768],[390,844],[1024,640],[768,620],[320,568]]){
   await page.setViewportSize({width,height});
   await page.goto(origin);
   await page.locator('#catalogList a').first().waitFor();
   assert.equal(await page.title(),'Review PDFs · MGL Review Studio');
   assert.equal(await page.locator('.catalog-brand').textContent(),'MGL Review Studio');
   await shot('catalog'+width);
   assert.equal(await ui('catalog').evaluate(e=>e.scrollWidth<=e.clientWidth),true);
   assert.equal(await ui('catalogCount').innerText(),'1 folder · 5 PDFs');
   await page.keyboard.press('/');
   assert.equal(await ui('catalogSearch').evaluate(e=>e===document.activeElement),true);
   await ui('catalogSearch').fill('төлөв');
   await ui('catalogStatus').selectOption('issues');
   assert.equal(await ui('catalogCount').innerText(),'1 PDF');
   assert.match(await ui('catalogList').innerText(),/Төлөвлөлт/);
   await ui('catalogStatus').selectOption('clear');
   assert.equal(await ui('catalogCount').innerText(),'0 PDFs');
   await ui('clearCatalog').click();
   for(const [key,expected] of [['issues',2],['pending',4],['clear',1]]){
     await ui('catalogStatus').selectOption(key);
     assert.equal(await page.locator('#catalogList a').count(),expected);
   }
   await ui('clearCatalog').click();
   await page.getByRole('link',{name:/Floor plans/}).click();
   await page.locator('#stage .prepared-sheet').waitFor();
   await page.locator('#onlineCount',{hasText:'2'}).waitFor();
   assert.equal(await page.locator('#follow').count(),0);
   await ui('liveState').click();
   await page.locator('#onlineList button').waitFor();
   assert.match(await ui('onlineList').innerText(),/Бат Өсөхбаяр/);
   const box=await ui('onlinePanel').boundingBox();
   assert.ok(box.x>=0&&box.x+box.width<=width&&box.y+box.height<=height,JSON.stringify({width,box}));
   await shot('online'+width);
   await page.keyboard.press('Escape');
   await ui('onlinePanel').waitFor({state:'hidden'});
   const icon=await page.locator('#onlineToggle .icon').boundingBox();
   await page.touchscreen.tap(icon.x+icon.width/2,icon.y+icon.height/2);
   await ui('onlinePanel').waitFor();
   await ui('onlineCount').click();
   await ui('onlinePanel').waitFor({state:'hidden'});
   await shot('drawing'+width);
   await bounds(width);
   await page.keyboard.press('/');
   assert.equal(await ui('search').evaluate(e=>e===document.activeElement),true);
   await ui('sheetReview').click();
   await ui('reviewStart').waitFor();
   await shot('review'+width);
   const reviewHeight=await bounds(width);
   await ui('moreTools').click();
   await ui('findTool').waitFor();
   await page.keyboard.press('Escape');
   await ui('closeSheetReview').click();
   if(await ui('reviewPanel').isHidden())await ui('toggleReview').click();
   await ui('markupMode').selectOption('separate');
   await ui('addPin').click();
   await ui('drawingHint').waitFor();
   if(width<=950)assert.ok(await ui('reviewPanel').isHidden());
   await ui('overlay').click();
   await ui('instruction').fill('Move door / check dimension');
   assert.equal(await ui('assigneeValue').textContent(),'Select a person (optional)');
   assert.equal(await ui('assignSubmit').innerText(),'Save markup');
   const picker=page.getByRole('button',{name:'Add people',exact:true});
   const search=ui('assigneeMenu').getByRole('combobox',{name:'Search people'});
   assert.ok(await ui('assigneeSearch').isHidden());
   if(width<=390)await picker.tap();
   else await picker.press('Enter');
   const suggestions=await openAssigneePicker(page);
   assert.equal(await picker.getAttribute('aria-expanded'),'true');
   assert.equal(await search.evaluate(input=>document.activeElement===input),true);
   assert.deepEqual(await suggestions.evaluateAll(list=>list.map(option=>option.dataset.assigneeId)),
     ['other','double','single','e','yo','o','peer','u','ue']);
   await search.fill('ӨСӨХ');
   assert.deepEqual(await suggestions.allTextContents(),['Өсөхбаяр Б.']);
   await search.press('Escape');
   assert.equal(await picker.getAttribute('aria-expanded'),'false');
   assert.ok(await search.isHidden());
   assert.equal(await picker.evaluate(button=>document.activeElement===button),true);
   await picker.click();
   await search.fill('no matching person');
   assert.equal(await ui('assigneeSearchStatus').innerText(),'No matching people');
   await search.press('Enter');
   assert.equal(await ui('assigneeValue').textContent(),'Select a person (optional)');
   await search.fill('usukhb');
   assert.deepEqual(await suggestions.allTextContents(),['Өсөхбаяр Б.']);
   if(width<=390)await suggestions.first().tap();
   else if(width<=950)await suggestions.first().click();
   else{
     await search.press('ArrowDown');
     assert.equal(await suggestions.first().getAttribute('aria-selected'),'true');
     await search.press('Enter');
   }
   assert.equal(await ui('assigneeValue').textContent(),'Өсөхбаяр Б.');
   assert.ok(await search.isHidden());
   assert.equal(await ui('assignSubmit').innerText(),'Assign correction');
   await pickAssignee(page,'');
   assert.equal(await ui('assignSubmit').innerText(),'Save markup');
   if(width===1366){
     await picker.click();
     await search.fill('bat');
     assert.deepEqual(await suggestions.evaluateAll(list=>list.map(option=>option.dataset.assigneeId)),['other','double','peer']);
     await search.fill('Дөлгөөн');
     assert.deepEqual(await suggestions.allTextContents(),['Дөлгөөн']);
     await search.press('Enter');
     assert.equal(await ui('assigneeValue').textContent(),'Дөлгөөн');
     await picker.click();
     await search.fill('Бат Эрдэнэ');
     assert.deepEqual((await suggestions.allTextContents()).sort(),['Бат Эрдэнэ Н. · double','Бат Эрдэнэ Н. · other']);
     await ui('assigneeSuggestions').getByRole('option',{name:'Бат Эрдэнэ Н. · other',exact:true}).click();
     await picker.click();
     assert.equal(await ui('assigneeSuggestions').locator('[aria-selected=true]').getAttribute('data-assignee-id'),'other');
     await ui('instruction').click();
     assert.ok(await search.isHidden());
   }
   await pickAssignee(page,'peer');
   assert.equal(await ui('assignSubmit').innerText(),'Assign correction');
   assert.ok(await ui('due').isVisible());
   const submit=await ui('assignSubmit').boundingBox(),bar=await page.locator('.viewer-bar').boundingBox();
   assert.ok(submit.y+submit.height<=bar.y+1,`Assign action below the toolbar at ${width}: ${Math.round(submit.y+submit.height)} vs ${Math.round(bar.y)}`);
   await bounds(width);
   await shot('draft'+width);
   await ui('cancelDraft').click();
   await ui('onlineToggle').click();
   await page.locator('#onlineList button:enabled').waitFor();
   await page.keyboard.press('ArrowDown');
   presence({...peer,x:.48});
   await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
   assert.equal(await page.locator('#onlineList button').evaluate(e=>e===document.activeElement),true);
   await page.keyboard.press('Enter');
   // The location must be applied without waiting for another presence message.
   await page.locator('#stage[data-sheet="2"]').waitFor();
   assert.equal(await ui('zoomLevel').textContent(),'300%');
   const offset=await page.evaluate(({cx,cy})=>{
     const view=document.querySelector('#viewport'),v=view.getBoundingClientRect();
     const stage=document.querySelector('#stage'),b=stage.getBoundingClientRect();
     if(stage.style.getPropertyValue('--sheet-rotation')!=='90deg')throw Error('Follow rotation');
     return Math.hypot(b.left+b.width*(1-cy)-v.left-view.clientWidth/2,b.top+b.height*cx-v.top-view.clientHeight/2);
   },peer);
   assert.ok(offset<1,'Follow center offset: '+offset);
   if(width<=950)assert.ok(await ui('reviewPanel').isHidden());
   const cursor=await page.locator('#stage .remote-cursor path').boundingBox();
   assert.ok(cursor.y>0&&cursor.y<height&&cursor.x>0&&cursor.x<width);
   await ui('stopFollowing').click({trial:true});
   await shot('following'+width);
   presence({...peer,page:3,zoom:2,rotation:0});
   await page.locator('#stage[data-sheet="3"]').waitFor();
   assert.equal(await ui('zoomLevel').textContent(),'200%');
   await ui('viewport').dispatchEvent('wheel',{deltaY:10});
   await ui('stopFollowing').waitFor({state:'hidden'});
   presence({...peer,revision:workspace.revisions[1].id});
   await ui('onlineToggle').click();
   await page.locator('#onlineList button',{hasText:'Sheet 2'}).waitFor();
   assert.equal(await ui('stage').getAttribute('data-sheet'),'3');
   await page.locator('#onlineList button',{hasText:'Sheet 2'}).click();
   await page.locator('#stage[data-sheet="2"]').waitFor();
   assert.equal(await ui('revisions').inputValue(),workspace.revisions[1].id);
   await ui('stopFollowing').click();
   await ui('stopFollowing').waitFor({state:'hidden'});
   await ui('onlineToggle').click();
   await page.locator('#onlineList button:enabled').click();
   await ui('stopFollowing').waitFor();
   if(width===1366){
     // Return to the original location while the intermediate version is still loading.
     const current=workspace.revisions[1].id;
     const manifest='**/revisions/'+revision+'/manifest';
     await page.route(manifest,async route=>{
       presence({...peer,revision:current},{connection:'new',actor:'new',name:'Дөлгөөн'});
       await page.locator('#onlineCount',{hasText:'3'}).waitFor();
       await route.fulfill({json:workspace.manifest});
     },{times:1});
     presence({...peer,page:1});
     await page.locator('#onlineCount',{hasText:'3'}).waitFor();
     await page.locator('#stage[data-sheet="2"]').waitFor();
     assert.equal(await ui('revisions').inputValue(),current);
     assert.equal(await ui('zoomLevel').textContent(),'300%');
   }
   presence();
   await page.locator('#onlineCount',{hasText:'1'}).waitFor();
   await ui('stopFollowing').waitFor({state:'hidden'});
   console.log('PASS online menu, follow page, zoom, rotation, revision and departure. Center offset (px)',offset);
   console.log('PASS',width,'x',height,'filters, search, review canvas',reviewHeight,'px, markup palette and bilingual assignee search');
 }
 me.role='employee';
 documents[0].owner='drawing-owner';
 workspace.members.push('drawing-owner');
 await page.setViewportSize({width:1366,height:768});
 await page.goto(origin+'/projects/'+documents[0].id);
 await page.locator('#stage .prepared-sheet').waitFor();
 assert.equal(await page.title(),documents[0].title+' · MGL Review Studio');
 if(await ui('reviewPanel').isHidden())await ui('toggleReview').click();
 await ui('markupMode').selectOption('separate');
 await ui('addPin').click();
 await ui('overlay').click();
 const options=await openAssigneePicker(page);
 assert.deepEqual(await options.evaluateAll(list=>list.map(option=>option.dataset.assigneeId)),['single','e','peer']);
 await ui('assigneeSearch').fill('Management');
 assert.deepEqual(await options.allTextContents(),['Дөлгөөн','Есүгэн Ц.']);
 await options.first().click();
 assert.equal(await ui('assigneeValue').textContent(),'Дөлгөөн');
 assert.match(await ui('assigneeHelp').textContent(),/shares this PDF/);
 assert.equal(await ui('assignSubmit').innerText(),'Assign correction');
 console.log('PASS a non-owner can select an eligible Management recipient through Add people');
 assert.deepEqual(errors,[]);
 assert.deepEqual(writes,[]);
}finally{await browser.close();}
