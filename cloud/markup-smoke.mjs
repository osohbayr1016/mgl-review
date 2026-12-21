// Playwright regression for a synthetic prepared drawing. All Review API requests stay in the fixture.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {PDFDocument} from 'pdf-lib';
import {resolve,sep,extname} from 'node:path';
import {readFile} from 'node:fs/promises';
import {names,freehand,multi,single,checkedShape} from '../web/markup-model.mjs';
import {checkScale} from './scale-smoke.mjs';
import {checkDraftReader} from './draft-reader-smoke.mjs';
import {checkMarkupText} from './markup-text-smoke.mjs';
import {pickAssignee} from './assignee-picker-test.mjs';

const live=process.argv[2]==='--live';
const root=resolve(process.argv[2]||'dist');
const origin=live?'https://mgl-review.pages.dev':'http://127.0.0.1:18535';
const id='d'.repeat(32),revision='e'.repeat(32),actor='reviewer';
const asMember=process.env.MGL_MARKUP_AS_MEMBER==='1';
const me={id:actor,name:'Synthetic User',role:asMember?'employee':'reviewer'};
const employee={id:'mgl:6',role:'employee',name:'Synthetic Engineer'};
const pdf=await PDFDocument.create();
for(let n=0;n<2;n++)pdf.addPage([800,620]);
// A resized print. A nominal 1:200 no longer agrees with these labelled spans.
const sheet=pdf.getPage(0);
const line=(x,y,x2,y2)=>sheet.drawLine({start:{x,y},end:{x:x2,y:y2},thickness:.3});
for(const x of [320,400,460])line(x,155,x,161);
line(320,155,400,155);
line(400,155,460,155);
sheet.drawText('8000',{x:351.1,y:159,size:8});
sheet.drawText('6000',{x:421.1,y:159,size:8});
const bytes=Buffer.from(await pdf.save());
const manifest={total_pages:2,bytes:bytes.length,preparation_state:'ready',prepared_pages:[[1,800,620,1],[2,800,620,1]]};
const drawing={id,title:'Markup regression',owner:asMember?'drawing-owner':actor};
const workspace={revision,manifest,members:[...new Set([drawing.owner,actor,employee.id])],revisions:[{id:revision}],issues:[],seq:0};
const browser=await chromium.launch({channel:process.env.PLAYWRIGHT_BROWSER_CHANNEL||(process.platform==='win32'?'msedge':undefined)});
const page=await browser.newPage({viewport:{width:1440,height:950}});
const errors=[];
const png=Buffer.from(await page.evaluate(()=>{
  const canvas=document.createElement('canvas');
  canvas.width=800;canvas.height=620;
  const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,800,620);
  return canvas.toDataURL().split(',')[1];
}),'base64');
page.on('pageerror',e=>{errors.push(e.message);console.error(e.message);});
page.setDefaultTimeout(15000);
await page.routeWebSocket('**/*',ws=>ws.close());
await page.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url()),p=url.pathname;
  if(url.origin!==origin)return route.abort();
  if(!p.startsWith('/api/')){
    if(live)return route.continue();
    const file=resolve(root,p.startsWith('/projects/')?'index.html':'.'+p);
    if(!file.startsWith(root+sep))return route.abort();
    const data=await readFile(file).catch(()=>null);
    if(!data)return route.fulfill({status:404});
    const types={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.svg':'image/svg+xml'};
    return route.fulfill({contentType:types[extname(file)],body:data});
  }
  const json=value=>route.fulfill({json:value});
  if(p==='/api/bootstrap')return json({me,employees:[me,employee],documents:[drawing],workspace,documentId:id});
  if(p.endsWith('/manifest'))return json(manifest);
  if(p.endsWith('/workspace'))return json(workspace);
  if(p.endsWith('/changes'))return json({events:[],to:0});
  if(p.endsWith('/original')){
    const range=/^bytes=(\d+)-(\d+)$/.exec(req.headers().range);
    if(!range)return route.abort();
    const start=Number(range[1]),end=Number(range[2]);
    return route.fulfill({status:206,contentType:'application/pdf',body:bytes.subarray(start,end+1),
      headers:{'Content-Range':`bytes ${start}-${end}/${bytes.length}`}});
  }
  if(p.includes('/prepared/'))return route.fulfill({contentType:'image/png',body:png});
  if(req.method()==='POST'&&p.endsWith('/issues')){
    const body=req.postDataJSON();
    const shape=checkedShape(body.shape,2);
    const issue={...body,shape,id:'c'.repeat(32),revision_id:revision,document_id:id,reviewer:drawing.owner,status:'open',
      anchor:shape.points[0],version:0,comments:[],attachments:[],history:[],activity:[]};
    workspace.issues.push(issue);
    return json(issue);
  }
  return json([]);
});
const drafts=page.locator('#overlay .draft-shape');
const trash=page.locator('#stage .markup-trash');
const badges=page.locator('#stage .draft-status');
async function checkDraftStatus(){
  await page.waitForFunction(()=>{
    const badge=document.querySelector('#stage .draft-status');
    if(!badge||badge.textContent!=='Not published'||getComputedStyle(badge).pointerEvents!=='none')return false;
    const b=badge.getBoundingClientRect(),sheet=document.querySelector('#stage').getBoundingClientRect();
    const separate=element=>{
      const r=element.getBoundingClientRect();
      return b.right<=r.left||b.left>=r.right||b.bottom<=r.top||b.top>=r.bottom;
    };
    return b.height>=20&&b.height<=28&&b.left>=sheet.left&&b.right<=sheet.right&&b.top>=sheet.top&&b.bottom<=sheet.bottom&&
      [...document.querySelectorAll('#stage .markup-trash,#overlay .draft-shape')].every(separate);
  });
}
async function checkTrashCorner(index=0){
  await page.waitForFunction(index=>{
    const draft=document.querySelectorAll('#overlay .draft-shape')[index];
    const mark=(draft?.querySelector('.cloud-outline')||draft)?.getBoundingClientRect();
    const button=document.querySelector('#stage .markup-trash')?.getBoundingClientRect();
    return mark&&button&&button.width>=30&&Math.abs(button.left-mark.right-5)<2&&
      Math.abs(mark.top-button.bottom-5)<2;
  },index);
}
async function checkCloudComment(text,above=false){
  const note=drafts.locator('.cloud-comment');
  assert.equal(await note.getAttribute('aria-label'),text);
  const [box,edge,sheet]=await Promise.all([note.boundingBox(),drafts.locator('.cloud-outline:not(.draft-hit)').boundingBox(),page.locator('#stage').boundingBox()]);
  assert(above?box.y+box.height<edge.y:box.y>edge.y+edge.height,JSON.stringify({box,edge}));
  assert(box.x>=sheet.x&&box.x+box.width<=sheet.x+sheet.width&&box.y>=sheet.y&&box.y+box.height<=sheet.y+sheet.height);
  const line=await note.locator('text').first().boundingBox();
  assert(line.width>line.height&&line.height>=12,JSON.stringify(line));
}
const tool=async kind=>{
  const control=page.locator('[data-tool="'+kind+'"]');
  if(!(await control.isVisible()))await page.locator('#moreTools').click();
  await control.click();
  assert.equal(await control.getAttribute('aria-pressed'),'true',kind);
};
const coords=async(x,y)=>{
  const b=await page.locator('#overlay').boundingBox();
  return [b.x+b.width*x,b.y+b.height*y];
};
const drag=async(x,y,x2,y2)=>{
  await page.mouse.move(...await coords(x,y));
  await page.mouse.down();await page.mouse.move(...await coords(x2,y2),{steps:7});await page.mouse.up();
};
const at=async(x,y)=>page.mouse.click(...await coords(x,y));
async function command(name){
  const control=page.locator('[data-command="'+name+'"]');
  if(!await control.isVisible())await control.locator('..').locator('..').locator('summary').click();
  await control.click();
}
async function ready(){
  await page.locator('#stage .prepared-sheet').waitFor();
  await page.locator('[data-tool="select"]:enabled').waitFor();
}
try{
  await checkMarkupText({page,workspace,drawing,actor,ready,url:origin+'/projects/'+id});
  await page.goto(origin+'/projects/'+id);await ready();
  await page.selectOption('#markupMode','separate');
  await checkDraftReader({page,drag,ready,tool,employee});
  await checkScale({page,drag,at,ready,drafts,tool,revision,actor});
  if(process.env.MGL_MARKUP_SCREENSHOT){
    await page.locator('#moreTools').click();
    await page.screenshot({path:process.env.MGL_MARKUP_SCREENSHOT.replace('fail.png','tools.png')});
    await page.locator('#moreTools').click();
  }
  for(const kind of Object.keys(names)){
    if(kind==='image'){
      await page.locator('#markupImage').setInputFiles({name:'sample.png',mimeType:'image/png',buffer:png});
      await page.locator('[data-tool="image"][aria-pressed="true"]').waitFor();
    }else await tool(kind);
    if(multi.has(kind)){
      await at(.25,.25);await at(.43,.49);await at(.65,.28);
      if(kind==='bezier')await at(.7,.55);
      if(['polygon','spline','polyline'].includes(kind))await page.locator('#finishPath').click();
    }else if(single.has(kind))await at(.3,.3);
    else await drag(.28,.28,.54,.54);
    assert.equal(await drafts.count(),1,kind);
    assert.equal(await drafts.first().getAttribute('data-kind'),kind);
    await checkDraftStatus();
    if(['cloud','text','callout'].includes(kind)){
      const comment=page.locator('#instruction');
      if(kind==='cloud')assert.equal(await drafts.locator('.cloud-comment').count(),0);
      assert.equal(await page.locator('[data-tool="'+kind+'"]').getAttribute('aria-pressed'),'false',kind);
      assert.equal(await page.locator('[data-tool="pan"]').getAttribute('aria-pressed'),'true',kind);
      assert(await comment.evaluate(el=>el===document.activeElement),kind+' should be ready to type');
      await page.keyboard.type('ctq');
      await page.keyboard.insertText(' Өрөө');
      assert.equal(await comment.inputValue(),'ctq Өрөө',kind);
      const label=drafts.getByText('ctq Өрөө',{exact:true});
      const box=await label.boundingBox();
      await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
      assert(!await comment.evaluate(el=>el===document.activeElement),kind+' should not take focus in Pan');
      assert.equal(await page.locator('.pdf-pick,.pdf-hit').count(),0);
      await tool('select');
      await label.click();
      assert.equal(await drafts.count(),1,kind+' click should keep one draft');
      await page.keyboard.press('g');
      assert.equal(await comment.inputValue(),'ctq Өрөөg',kind);
      await checkTrashCorner();
      if(kind==='cloud'){
        await checkCloudComment('ctq Өрөөg');
        assert.equal(await drafts.locator('.cloud-comment text').textContent(),'ctq Өрөөg');
        await drafts.locator('.cloud-comment').click();
        assert(await comment.evaluate(el=>el===document.activeElement));
        await page.click('#plus');
        await checkTrashCorner();
        await checkCloudComment('ctq Өрөөg');
        await checkDraftStatus();
        await page.click('#rotate');
        await page.waitForSelector('#sheetFrame.turning-sheets',{state:'detached'});
        await checkTrashCorner();
        await checkCloudComment('ctq Өрөөg');
        await checkDraftStatus();
        await page.click('#rotateLeft');
        await page.waitForSelector('#sheetFrame.turning-sheets',{state:'detached'});
        await page.click('#fit');
      }
      await trash.click();
      await trash.waitFor({state:'hidden'});
      assert.equal(await drafts.count(),0,kind);
      assert.equal(await badges.count(),0,kind);
      assert.equal(await page.locator('#deleteMarkupDialog').isVisible(),false);
      await page.click('#undo');
      assert.equal(await comment.inputValue(),'ctq Өрөөg');
      assert.equal(await drafts.count(),1);
      await checkDraftStatus();
    }
    if(kind==='cloud'){
      await page.getByText('A revision cloud is a wavy outline', {exact:false}).waitFor();
      const people=page.getByRole('button',{name:'Add people'});
      assert(await people.isVisible());
      assert((await people.boundingBox()).y<(await page.locator('#objectControls').boundingBox()).y);
    }
    if(kind==='hyperlink'){
      await page.locator('#linkAddress').fill('https://example.org/drawing');
      assert.equal(await page.locator('#draftLink a').getAttribute('rel'),'noopener noreferrer');
    }
    if(kind==='region')await page.locator('#linkSheet').selectOption('2');
    if(kind==='dimension')assert.match(await drafts.textContent(),/ mm/);
    if(kind==='bookmark'){
      await page.locator('#drawingLabel').fill('North elevation');
      await page.locator('#moreTools').click();
      await page.locator('#bookmarkList button').filter({hasText:'North elevation'}).waitFor();
      await page.locator('#moreTools').click();
    }
    const shape=await page.evaluate(()=>{
      const entry=Object.keys(sessionStorage).find(k=>k.startsWith('mgl-draft:'));
      return JSON.parse(sessionStorage.getItem(entry)).items[0].shape;
    });
    checkedShape(shape,2);
    if(freehand.has(kind))assert(shape.points.length>2);
    await trash.waitFor();
    await page.locator('#cancelDraft').click();
    assert.equal(await drafts.count(),0);
    assert.equal(await badges.count(),0);
  }
  console.log('PASS',Object.keys(names).length,'drawing tools, draft labels, persisted geometry and link controls');
  await tool('pin');await at(.016,.018);
  await checkDraftStatus();
  await page.click('#reviewBack');
  await checkDraftStatus();
  await page.emulateMedia({media:'print'});
  assert(await badges.isHidden());
  await page.emulateMedia({media:'screen'});
  await page.click('#resumeDraft');
  await page.click('#cancelDraft');
  assert.equal(await badges.count(),0);
  console.log('PASS edge pin, closed editor, print exclusion and cancellation');
  await tool('cloud');await drag(.96,.985,.78,.83);
  const long='Хаалга болон ханыг шалгана уу\nХэмжээс буруу байна\nГурав дахь мөр\nДөрөв дэх мөр';
  await page.fill('#instruction',long);
  await checkCloudComment(long,true);
  await checkDraftStatus();
  await trash.waitFor();
  await page.waitForFunction(()=>{
    const a=document.querySelector('#overlay .cloud-comment').getBoundingClientRect();
    const b=document.querySelector('#stage .markup-trash').getBoundingClientRect();
    return b.right<=a.left||b.left>=a.right||b.bottom<=a.top||b.top>=a.bottom;
  });
  assert.equal(await drafts.locator('.cloud-comment text').count(),3);
  assert.match(await drafts.locator('.cloud-comment').textContent(),/…$/);
  await page.reload();await ready();
  assert.equal(await page.inputValue('#instruction'),long);
  await checkCloudComment(long,true);
  await page.fill('#instruction','   ');
  assert.equal(await drafts.locator('.cloud-comment').count(),0);
  await page.click('#cancelDraft');
  console.log('PASS cloud comment, clear, zoom, rotation, edge placement and full draft recovery');
  await tool('text');await at(.35,.37);await page.keyboard.type('Keep');
  await tool('text');await at(.65,.67);await page.keyboard.type('Remove');
  const firstLabel=drafts.getByText('Keep',{exact:true});
  const firstBox=await firstLabel.boundingBox();
  const x=firstBox.x+firstBox.width/2,y=firstBox.y+firstBox.height/2;
  await page.mouse.click(x,y);
  await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+50,y+12,{steps:5});await page.mouse.up();
  assert.equal(await page.inputValue('#instruction'),'Remove','Pan must not switch drafts');
  assert.equal(await page.evaluate(()=>getSelection().toString()),'');
  await tool('select');await firstLabel.click();
  assert.equal(await page.inputValue('#instruction'),'Keep');
  await drafts.getByText('Remove',{exact:true}).click();
  assert.equal(await page.inputValue('#instruction'),'Remove');
  // The trash button follows the new selection on the next animation frame.
  await checkTrashCorner(1);
  await trash.press('Enter');
  assert.equal(await drafts.count(),1);
  assert.equal(await drafts.textContent(),'Keep');
  await firstLabel.click();await trash.click();
  assert.equal(await drafts.count(),0);
  console.log('PASS markup trash position, zoom, rotation, typing, undo and single draft deletion');
  await tool('pin');await at(.35,.37);
  await tool('erase');await at(.35,.37);
  await drafts.waitFor({state:'detached'});
  console.log('PASS Pan leaves draft selection and text alone, Select switches drafts, Erase removes the target');
  await tool('line');await drag(.18,.38,.60,.38);await drag(.5,.21,.5,.67);
  await tool('select');await at(.35,.38);
  await page.keyboard.down('Shift');await at(.5,.24);await page.keyboard.up('Shift');
  assert.equal(await page.locator('#objectCount').textContent(),'2 selected');
  await trash.waitFor({state:'hidden'});
  await page.locator('#moreTools').click();
  await page.locator('[data-modify=trim]').click();
  await page.locator('#finishPath').click();
  const readShapes=()=>page.evaluate(()=>{
    const key=Object.keys(sessionStorage).find(k=>k.startsWith('mgl-draft:'));
    return JSON.parse(sessionStorage.getItem(key)).items.map(i=>i.shape);
  });
  const trimmed=await readShapes();
  assert(Math.abs(trimmed[0].points[1].x-trimmed[1].points[0].x)<1e-5);
  await command('offset');assert.equal(await drafts.count(),3);
  await page.locator('#viewport').focus();await page.keyboard.press('g');
  assert.equal(await drafts.count(),4);
  await command('similar');await command('delete');assert.equal(await drafts.count(),0);
  console.log('PASS Shift selection, trim with cutting edge, offset, repeat and select similar');
  await tool('rect');await drag(.2,.25,.45,.5);await drag(.3,.34,.58,.61);
  await tool('select');await drag(.12,.17,.7,.68);
  assert.equal(await page.locator('#objectCount').textContent(),'2 selected');
  await command('group');
  await page.keyboard.down('Alt');await drag(.2,.38,.29,.45);await page.keyboard.up('Alt');
  assert.equal(await drafts.count(),4);
  await page.locator('#undo').click();assert.equal(await drafts.count(),2);
  await page.locator('#redo').click();assert.equal(await drafts.count(),4);
  await page.locator('#undo').click();await command('ungroup');
  await command('union');await page.locator('#overlay [data-kind=polygon]').waitFor();
  assert.equal(await drafts.count(),1);
  const handles=page.locator('#overlay [data-vertex]');
  const count=await handles.count();assert(count>=6);
  const old=await handles.first().getAttribute('cx');
  const handle=await handles.first().boundingBox();
  await page.mouse.move(handle.x+handle.width/2,handle.y+handle.height/2);await page.mouse.down();
  await page.mouse.move(handle.x+20,handle.y+20,{steps:4});await page.mouse.up();
  assert.notEqual(await handles.first().getAttribute('cx'),old);
  await command('insert');assert.equal(await handles.count(),count+1);
  await command('remove');assert.equal(await handles.count(),count);
  await command('lock');assert.equal(await handles.count(),0);
  await trash.waitFor({state:'hidden'});
  await command('unlock');assert.equal(await handles.count(),count);
  await page.reload();await ready();assert.equal(await drafts.count(),1);
  const instruction=page.locator('#instruction');
  const quick=page.locator('#draft .quick-comments');
  const size='Хэмжээс буруу байна',duplicate='Давхардсан байна',spelling='Үг үсгийн алдаатай байна';
  const clickPhrase=name=>quick.getByRole('button',{name,exact:true}).click();
  await clickPhrase(size);
  assert.equal(await instruction.inputValue(),size);
  assert(await instruction.evaluate(field=>document.activeElement===field));
  await clickPhrase(duplicate);
  assert.equal(await instruction.inputValue(),size+' '+duplicate);
  await instruction.fill('А-01: энд.');
  await instruction.evaluate(field=>field.setSelectionRange(6,9));
  await clickPhrase(spelling);
  assert.equal(await instruction.inputValue(),'А-01: '+spelling+'.');
  await instruction.fill('а'.repeat(3998));
  await clickPhrase(size);
  assert.equal((await instruction.inputValue()).length,3998);
  assert.match(await quick.innerText(),/4000/);
  await instruction.fill('А-01:');
  await quick.getByRole('button',{name:/Quick Comments/}).click();
  const editor=page.getByRole('dialog',{name:'Quick Comments'});
  const custom='Тэнхлэгийг шалгана уу';
  await editor.locator('textarea').fill([size,duplicate,spelling,custom].join('\n'));
  await editor.getByRole('button',{name:'Хадгалах'}).click();
  await clickPhrase(custom);
  assert.equal(workspace.issues.length,0);
  if(process.env.MGL_MARKUP_SCREENSHOT)await page.locator('#draft').screenshot({path:process.env.MGL_MARKUP_SCREENSHOT.replace('fail.png','quick.png')});
  await page.reload();await ready();
  await quick.getByRole('button',{name:custom}).waitFor();
  assert.equal(await instruction.inputValue(),'А-01: '+custom);
  await pickAssignee(page,employee.id);
  await page.locator('#assignSubmit').click();
  await page.locator('#overlay [data-issue][data-kind=polygon]').waitFor();
  assert.equal(await badges.count(),0);
  assert.equal(workspace.issues.length,1);
  assert.equal(workspace.issues[0].instruction,'А-01: '+custom);
  if(asMember)await trash.waitFor({state:'hidden'});
  else{
    await trash.click();
    await page.locator('#deleteMarkupDialog').waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#overlay [data-issue]').count(),1);
  }
  console.log('PASS Quick Comments, selection, length limit, personal list, draft recovery and explicit assignment as '+(asMember?'a drawing member':'the owner'));
  for(let i=0;i<10 && await page.locator('#undo').isEnabled();i++) {
    const previous=await drafts.count();
    await page.locator('#undo').click();
    if(await drafts.count()>0||previous>0)break;
    if(!await page.locator('#undo').isEnabled())break;
  }
  assert.equal(await page.locator('#overlay [data-draft][data-kind=rect]').count(),0,'Published compound must stay published');
  assert.equal(await page.locator('#overlay [data-issue][data-kind=polygon]').count(),1);
  console.log('PASS window selection, group, Alt-drag, undo and redo, boolean, vertex editing, lock, reload and assignment');
  for(const width of [390,320]){
    await page.setViewportSize({width,height:780});
    await page.locator('#reviewPanel').waitFor({state:'hidden'});
    await page.locator('#moreTools').click();
    await page.waitForFunction(()=>{
      const b=document.querySelector('.shape-popup').getBoundingClientRect();
      return b.width>0&&b.left>=0&&b.right<=innerWidth&&b.bottom<=innerHeight;
    });
    const b=await page.locator('.shape-popup').boundingBox();
    assert(b.x>=0&&b.x+b.width<=width&&b.y>=0&&b.y+b.height<=780,JSON.stringify(b));
    if(process.env.MGL_MARKUP_SCREENSHOT&&width===390)await page.screenshot({path:process.env.MGL_MARKUP_SCREENSHOT.replace('fail.png','mobile.png')});
    await page.locator('#findTool').fill('spline');
    await page.locator('[data-tool=spline]').click();
  }
  assert.deepEqual(errors,[]);
  console.log('PASS 320 and 390 px tool palette');
} catch (error){
  console.error(await page.locator('#toast').textContent().catch(()=>''));
  if(process.env.MGL_MARKUP_SCREENSHOT)await page.screenshot({path:process.env.MGL_MARKUP_SCREENSHOT}).catch(()=>{});
  throw error;
} finally {await browser.close();}
