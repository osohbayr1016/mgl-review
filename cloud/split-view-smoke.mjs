// Run with a Pages distribution path or --live. All API data stays in this fixture.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {PDFDocument,rgb} from 'pdf-lib';
import {readFile} from 'node:fs/promises';
import {resolve,sep,extname} from 'node:path';

const live=process.argv[2]==='--live',root=resolve(process.argv[2]||'dist');
const origin=live?'https://mgl-review.pages.dev':'http://127.0.0.1:18535';
const [a,b,c,r,s,t,prior]='abcdef0'.split('').map(x=>x.repeat(32));
const me={id:'tester',role:'reviewer',name:'Reviewer'};
const documents=[a,b,c].map((id,i)=>({id,title:['Floor plans','Details','Restricted'][i],owner:me.id}));
const manifests=new Map(),originals=new Map();
for(const [id,count] of [[r,3],[s,2],[t,1],[prior,1]]){
 const pdf=await PDFDocument.create();
 const prepared_pages=[];
 for(let n=1;n<=count;n++){
  const [w,h]=id===r&&n!==3?[800,600]:[600,800];
  pdf.addPage([w,h]).drawRectangle({x:50,y:50,width:w-100,height:h-100,borderColor:rgb(0,.3,.6),borderWidth:n});
  prepared_pages.push([n,w,h,1]);
 }
 const bytes=Buffer.from(await pdf.save());
 originals.set(id,bytes);
 manifests.set(id,{total_pages:count,preparation_state:'ready',prepared_pages,bytes:bytes.length});
}
const pin={id:'1'.repeat(32),revision_id:r,document_id:a,page:1,author:me.id,status:'markup',
 instruction:'Check line',shape:{kind:'pin',points:[{x:.75,y:.5}]},version:0,history:[],comments:[],attachments:[]};
const workspace={revision:r,manifest:manifests.get(r),members:[me.id],revisions:[{id:r},{id:prior}],issues:[pin],seq:0};
const browser=await chromium.launch({channel:process.env.PLAYWRIGHT_BROWSER_CHANNEL||(process.platform==='win32'?'msedge':undefined)});
const page=await browser.newPage({viewport:{width:1440,height:950}});
page.setDefaultTimeout(10000);
const errors=[],ranges=[],writes=[],downloads=[];
const referenceDetail=Promise.withResolvers();
page.on('pageerror',error=>{errors.push(error.message);console.error(error.message);});
const images=new Map();
for(const [id,m] of manifests){
 for(const [n,w,h] of m.prepared_pages){
  const png=await page.evaluate(({n,w,h,title})=>{
   const canvas=document.createElement('canvas');
   canvas.width=w;canvas.height=h;
   const ctx=canvas.getContext('2d');
   ctx.fillStyle='white';ctx.fillRect(0,0,w,h);
   ctx.strokeStyle='#006b9e';ctx.lineWidth=4;ctx.strokeRect(50,50,w-100,h-100);
   ctx.fillStyle='#006b9e';ctx.font='36px sans-serif';ctx.fillText(title+' '+n,88,120);
   for(const [i,color] of ['black','red','blue'].entries()){
    ctx.fillStyle=color;ctx.fillRect(w*(i+1)/8-10,h/2-10,20,20);
   }
   return canvas.toDataURL().split(',')[1];
  },{n,w,h,title:id===r?'Floor plans':'Details'});
  images.set(id+n,Buffer.from(png,'base64'));
 }
}
let hold=false,release,held;
const pending=new Promise(resolve=>{held=resolve;});
const gate=new Promise(resolve=>{release=resolve;});
let deny=true;
await page.routeWebSocket('**/*',ws=>ws.close());
await page.route('**/*',async route=>{
 const req=route.request(),url=new URL(req.url()),p=url.pathname;
 if(url.origin!==origin)return route.abort();
 if(!p.startsWith('/api/')){
  if(live)return route.continue();
  const file=resolve(root,p.startsWith('/projects/')?'index.html':'.'+p);
  if(!file.startsWith(root+sep))return route.abort();
  const body=await readFile(file).catch(()=>null);
  if(!body)return route.fulfill({status:404});
  const types={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.svg':'image/svg+xml'};
  return route.fulfill({contentType:types[extname(file)],body});
 }
 const json=json=>route.fulfill({json});
 if(req.method()!=='GET')writes.push(p);
 if(p==='/api/bootstrap')return json({me,documents,employees:[me],workspace,documentId:a});
 if(p.endsWith('/workspace'))return json(workspace);
 if(p.endsWith('/changes'))return json({events:[],to:0});
 if(p==='/api/documents/'+c+'/revisions'&&deny)return route.fulfill({status:403,json:{detail:'Access denied'}});
 if(p.endsWith('/revisions'))return json([{id:s},{id:t}]);
 const [,,,id,action,n]=p.split('/');
 if(action==='manifest'){
  if(hold&&id===t){held();await gate;}
  return json(manifests.get(id));
 }
 if(action==='prepared')return route.fulfill({contentType:'image/png',body:images.get(id+n)});
 if(action==='original'&&!req.headers().range){
  // The one-time local copy is separate from on-demand range reads.
  downloads.push(id);
  const body=originals.get(id);
  return route.fulfill({headers:{'Content-Type':'application/pdf','Content-Length':String(body.length)},body});
 }
 if(action==='original'){
  const body=originals.get(id);
  ranges.push([id,req.headers().range]);
   if(id===s)await referenceDetail.promise;
  return route.fulfill({status:206,headers:{'Content-Range':'bytes 0-'+(body.length-1)+'/'+body.length},body});
 }
 return json([]);
});
const $=id=>page.locator('#'+id);
const dark=page.getByRole('button',{name:'Dark Drawing Mode',exact:true});
// Read composited pixels. Drawing the PDF canvas into another canvas skips CSS filters.
async function samples(element,fractions=[.5],vertical=false){
 const png=(await element.screenshot({animations:'disabled'})).toString('base64');
 return page.evaluate(async({png,fractions,vertical})=>{
  const image=await createImageBitmap(new Blob([Uint8Array.fromBase64(png)],{type:'image/png'}));
  const ctx=new OffscreenCanvas(image.width,image.height).getContext('2d',{willReadFrequently:true});
  ctx.drawImage(image,0,0);
  return fractions.map(x=>[...ctx.getImageData(image.width*(vertical ? .5 : x),image.height*(vertical ? x : .5),1,1).data.slice(0,3)]);
 },{png,fractions,vertical});
}
const angles=()=>page.locator('.sheet-stage').evaluateAll(stages=>stages.map(s=>
 parseInt(getComputedStyle(s).getPropertyValue('--sheet-rotation'))));
const settled=()=>page.waitForFunction(()=>!document.querySelector('.turning-sheets'));
async function checkFit(element,viewport,landscape){
 await settled();
 const box=await element.boundingBox(),view=await viewport.boundingBox();
 assert.equal(box.width>box.height,landscape);
 assert.ok(box.x>=view.x-1&&box.y>=view.y-1&&box.x+box.width<=view.x+view.width+1&&box.y+box.height<=view.y+view.height+1,
  JSON.stringify({box,view}));
}
const isDark=rgb=>rgb.every(v=>v<55);
const check=async(id,n)=>{
 await page.locator('#referenceFrame img[src*="'+id+'/prepared/'+n+'/fit.png"]').waitFor();
 assert.equal(await $('referencePage').inputValue(),String(n));
 assert.equal(await $('documents').inputValue(),a);
 assert.equal(await $('revisions').inputValue(),r);
};
try{
 await page.emulateMedia({reducedMotion:'no-preference'});
 await page.goto(origin+'/projects/'+a);
 await page.locator('#stage .prepared-sheet').waitFor();
 const probes=[.125,.25,.375,.5,.75];
 const normal=await samples($('stage'),probes);
 assert.equal(await dark.getAttribute('aria-pressed'),'false');
 assert.deepEqual(normal[0],[0,0,0]);
 assert.deepEqual(normal[3],[255,255,255]);
 assert.ok(normal[4][0]>180&&normal[4][1]<80);
 // Freeze a partial turn and check the actual SVG plane, including the red pin.
 const midpoint=await page.evaluate(()=>{
  document.querySelector('#rotate').click();
  const turn=document.querySelector('#stage .sheet-face').getAnimations().find(a=>a.id==='sheet-turn');
  turn.pause();
  const view=document.querySelector('#viewport').getBoundingClientRect();
  let outside=0;
  for(const fraction of [.1,.2,.3,.4,.5,.6,.7,.8,.9,.36]){
   turn.currentTime=turn.effect.getTiming().duration*fraction;
   const box=document.querySelector('#paper').getBoundingClientRect();
   outside=Math.max(outside,view.left-box.left,view.top-box.top,box.right-view.right,box.bottom-view.bottom);
  }
  const overlay=document.querySelector('#overlay'),matrix=overlay.getScreenCTM();
  const center=new DOMPoint(600,300).matrixTransform(matrix);
  const pin=overlay.querySelector('[data-issue] circle').getBoundingClientRect();
  return {angle:Math.atan2(matrix.b,matrix.a)*180/Math.PI,outside,
   error:Math.hypot(pin.x+pin.width/2-center.x,pin.y+pin.height/2-center.y)};
 });
 assert.ok(midpoint.angle>10&&midpoint.angle<80&&midpoint.error<1&&midpoint.outside<1,JSON.stringify(midpoint));
 if(process.env.SPLIT_SHOTS)await page.screenshot({path:resolve(process.env.SPLIT_SHOTS,'turn.png')});
 const jump=await page.evaluate(()=>{
  const overlay=document.querySelector('#overlay');
  const corner=()=>new DOMPoint(0,0).matrixTransform(overlay.getScreenCTM());
  const before=corner();
  document.querySelector('#rotateLeft').click();
  const after=corner();
  return Math.hypot(after.x-before.x,after.y-before.y);
 });
 assert.ok(jump<1,'turn reversal jumped '+jump+'px');
 await settled();
 assert.deepEqual(await angles(),[0,0,0]);
 await page.emulateMedia({reducedMotion:'reduce'});
 await $('rotateLeft').click();
 assert.deepEqual(await angles(),[270,0,0]);
 assert.equal(await page.locator('.turning').count(),0);
 await page.emulateMedia({reducedMotion:'no-preference'});
 const trace=await page.evaluate(async()=>{
  const frames=[];
  const overlay=document.querySelector('#overlay');
  document.querySelector('#rotate').click();
  const start=performance.now();
  do{
   await new Promise(requestAnimationFrame);
   const matrix=overlay.getScreenCTM();
   frames.push([Math.round(performance.now()-start),Math.round(Math.atan2(matrix.b,matrix.a)*180/Math.PI)]);
  }while(document.querySelector('.turning-sheets')&&performance.now()-start<1500);
  return frames;
 });
 assert.ok(trace.some(([,angle])=>angle>-90&&angle<0));
 assert.ok(trace.every(([,angle])=>angle>=-90&&angle<=0),'270° to 0° should take the short clockwise path');
 assert.equal(Math.abs(trace.at(-1)[1]),0);
 console.log('PASS rotation, pin and reversal error in px',midpoint.error,jump,'clockwise frames [ms, degrees]',JSON.stringify(trace));
 await $('rotate').click();
 assert.deepEqual(await angles(),[90,0,0]);
 await checkFit($('stage'),$('viewport'),false);
 assert.deepEqual(await samples($('stage'),probes,true),normal);
 await page.locator('#pageList img[src]').first().waitFor();
 const thumb=page.locator('#pageList .sheet-preview').first();
 const [[red,green,blue]]=await samples(thumb,[.25],true);
 assert.ok(red>200&&green<110&&blue<110,'red reference square should move to the upper quarter of the thumbnail');
 assert.deepEqual(ranges,[]);
 assert.deepEqual(downloads,[],'Browsing prepared sheets never downloads the original');
 // Selecting a drawing tool reads the performer on the primary sheet.
 // Keep this request separate from the subsequent split-view checks.
 const performerRead=page.waitForRequest('**/revisions/'+r+'/original');
 await page.locator('[data-tool="arrow"]').click();
 const rotated=await $('overlay').boundingBox();
 await page.mouse.move(rotated.x+.3*rotated.width,rotated.y+.2*rotated.height);
 await page.mouse.down();
 await page.mouse.move(rotated.x+.7*rotated.width,rotated.y+.6*rotated.height,{steps:4});
 await page.mouse.up();
 await page.locator('#overlay [data-draft]').waitFor();
 const points=await page.evaluate(()=>{
  const key=Object.keys(sessionStorage).find(k=>k.startsWith('mgl-draft:'));
  return JSON.parse(sessionStorage.getItem(key)).items[0].shape.points;
 });
 for(const [i,[x,y]] of [[.2,.7],[.6,.3]].entries()){
  assert.ok(Math.abs(points[i].x-x)<.004&&Math.abs(points[i].y-y)<.004);
 }
 if(await $('taskOptions').isVisible())await $('taskOptions').click();
 await $('cancelDraft').click();
 await performerRead;
 assert.equal(ranges.length,1);
 assert.equal(ranges[0][0],r);
 assert.match(ranges[0][1],/^bytes=0-/);
 ranges.length=0;
 await $('viewport').focus();
 await page.keyboard.press(']');
 assert.deepEqual(await angles(),[180,0,0]);
 await page.keyboard.press('[');
 assert.deepEqual(await angles(),[90,0,0]);
 await $('lastPage').click();
 await page.locator('#stage[data-sheet="3"] .prepared-sheet').waitFor();
 await checkFit($('stage'),$('viewport'),false);
 await $('rotateLeft').click();
 await checkFit($('stage'),$('viewport'),true);
 assert.deepEqual(await angles(),[90,0,270]);
 await page.reload();
 await page.locator('#stage .prepared-sheet').waitFor();
 assert.deepEqual(await angles(),[90,0,270]);
 await $('revisions').selectOption(prior);
 await page.locator('#stage img[src*="'+prior+'/prepared/"]').waitFor();
 assert.deepEqual(await angles(),[0]);
 await $('revisions').selectOption(r);
 await page.locator('#stage img[src*="'+r+'/prepared/"]').waitFor();
 assert.deepEqual(await angles(),[90,0,270]);
 await $('singlePage').click();
 await $('lastPage').click();
 await checkFit($('stage'),$('viewport'),true);
 await $('viewOptions').click();
 assert.ok(await $('rotateAllRight').evaluate(b=>b.scrollWidth<=b.clientWidth));
 if(process.env.SPLIT_SHOTS)await page.screenshot({path:resolve(process.env.SPLIT_SHOTS,'rotate.png')});
 await $('rotateAllRight').click();
 assert.deepEqual(await angles(),[180,90,0]);
 await $('viewOptions').click();
 await $('rotateAllLeft').click();
 assert.deepEqual(await angles(),[90,0,270]);
 await $('viewOptions').click();
 await $('resetRotations').click();
 await page.reload();
 await page.locator('#stage .prepared-sheet').waitFor();
 assert.deepEqual(await angles(),[0,0,0]);
 console.log('PASS per-sheet turns, PDF and pin pixels, arrow coordinates, thumbnail, landscape fit, shortcuts, reload, revisions, all sheets and reset');
 const initial=await $('stage').boundingBox();
 await dark.press('Space');
 assert.equal(await dark.getAttribute('aria-pressed'),'true');
 const night=await samples($('stage'),probes);
 assert.ok(isDark(night[3])&&night[0].every(v=>v>200),JSON.stringify(night));
 assert.ok(night[1][0]>night[1][2]&&night[2][2]>night[2][0]);
 assert.deepEqual(night[4],normal[4]);
 assert.deepEqual(await $('stage').boundingBox(),initial);
 await page.emulateMedia({media:'print'});
 assert.equal(await page.locator('#stage .prepared-sheet').evaluate(i=>getComputedStyle(i).filter),'none');
 await page.emulateMedia({media:'screen'});
 await page.reload();
 await page.locator('#stage .prepared-sheet').waitFor();
 assert.equal(await dark.getAttribute('aria-pressed'),'true');
 await page.locator('#pageList img[src]').first().waitFor();
 assert.ok(isDark((await samples(page.locator('#pageList img').first()))[0]));
 await $('viewOptions').click();
 await $('compare').click();
 await $('compareGrid').waitFor();
 for(const id of ['beforeImage','afterImage'])assert.ok(isDark((await samples($(id)))[0]));
 await page.locator('[data-close="compareDialog"]').click();
 await $('splitView').click();
 await check(r,2);
 assert.ok(isDark((await samples($('stage')))[0]));
 assert.ok(isDark((await samples(page.locator('#referenceFrame img')))[0]));
 assert.equal(await $('singlePage').getAttribute('aria-pressed'),'true');
 assert.equal(await $('pages').isVisible(),false);
 assert.equal(await $('reviewPanel').isVisible(),false);
 await $('referenceViewport').press('PageDown');
 await check(r,3);
 const reference=page.locator('#referenceFrame img');
 await checkFit(reference,$('referenceViewport'),false);
 await $('referenceRotateRight').click();
 assert.equal(await page.locator('.reference-sheet.turning').count(),1);
 await checkFit(reference,$('referenceViewport'),true);
 assert.deepEqual(await angles(),[0,0,0]);
 await $('referenceViewport').press('[');
 await checkFit(reference,$('referenceViewport'),false);
 assert.equal(await $('stage').getAttribute('data-sheet'),'1');
 await $('nextPage').click();
 await check(r,3);
 assert.equal(await $('stage').getAttribute('data-sheet'),'2');
 await $('referenceDocument').selectOption(b);
 await check(s,1);
 await $('referencePage').selectOption('2');
 await check(s,2);
 assert.equal(ranges.length,0);
 const leftZoom=await $('zoomLevel').textContent();
 for(let i=0;i<4;i++)await $('referencePlus').click();
 await $('referenceProgress').waitFor();
 assert.ok(await $('detailProgress').isHidden());
 assert.equal(await $('referenceProgress').getAttribute('aria-valuenow'),'0');
 assert.equal(await $('referenceProgress').evaluate(el=>getComputedStyle(el,'::after').content),'none');
 assert.ok(await $('referenceProgress').evaluate(bar=>bar.parentElement.contains(document.querySelector('#referenceDocument'))));
 await $('referenceFit').click();
 assert.ok(await $('referenceProgress').isHidden());
 for(let i=0;i<4;i++)await $('referencePlus').click();
 await $('referenceProgress').waitFor();
 referenceDetail.resolve();
 await page.waitForFunction(()=>document.querySelector('#referenceFrame img')?.naturalHeight===2560);
 await $('referenceProgress').waitFor({state:'hidden'});
 assert.equal(await $('zoomLevel').textContent(),leftZoom);
 assert.equal(ranges[0][0],s);
 assert.match(ranges[0][1],/^bytes=0-/);
 const box=await $('referenceViewport').boundingBox();
 await page.mouse.move(box.x+80,box.y+80);
 await page.mouse.down();await page.mouse.move(box.x+145,box.y+145);await page.mouse.up();
 assert.ok(await $('referenceViewport').evaluate(v=>v.scrollTop>0));
 await $('referenceFit').click();
 assert.equal(await $('referenceViewport').evaluate(v=>v.scrollTop),0);
 await $('referenceRevision').selectOption(t);
 await check(t,1);
 assert.ok(await $('referenceNext').isDisabled());
 await $('referenceDocument').selectOption(c);
 await $('referenceRetry').waitFor();
 assert.equal(await $('referenceStatus').textContent(),'Access denied');
 assert.equal(await page.locator('#referenceFrame img').count(),0);
 deny=false;
 await $('referenceRetry').click();
 await check(s,1);
 hold=true;
 await $('referenceRevision').selectOption(t);
 await pending;
 await $('referenceDocument').selectOption(a);
 await check(r,3);
 release();
 for(const width of [1440,1024,768,390,320]){
  await page.setViewportSize({width,height:850});
  await page.waitForFunction(()=>document.querySelector('#referenceFrame img')?.width>0);
  const left=await $('viewport').boundingBox(),right=await $('referenceViewport').boundingBox();
  assert.ok(width>650?left.x+left.width<=right.x:left.y+left.height<=right.y);
  assert.ok(left.height>60&&right.height>60);
  assert.ok(await $('referencePane').evaluate(p=>p.scrollWidth<=p.clientWidth+1));
  const toggle=await dark.boundingBox();
  assert.ok(toggle.x>=0&&toggle.x+toggle.width<=width&&toggle.y+toggle.height<=850);
  for(const id of ['rotate','rotateLeft','referenceRotateLeft','referenceRotateRight']){
   const box=await $(id).boundingBox();
   assert.ok(box.x>=0&&box.x+box.width<=width&&box.y+box.height<=850);
  }
  if(process.env.SPLIT_SHOTS)await page.screenshot({path:resolve(process.env.SPLIT_SHOTS,width+'.png')});
 }
 await check(r,3);
 await $('closeSplit').click();
 assert.equal(await $('splitView').getAttribute('aria-pressed'),'false');
 assert.equal(await $('continuousPages').getAttribute('aria-pressed'),'true');
 assert.equal(await $('stage').getAttribute('data-sheet'),'2');
 assert.equal(await page.locator('#referenceFrame img').count(),0);
 await page.setViewportSize({width:1440,height:950});
 await page.reload();
 await page.locator('#stage .prepared-sheet').waitFor();
 await $('zoomLevel').click();
 await $('viewerValue').fill('175');
 await $('viewerValue').press('Enter');
 const tile=page.locator('#tiles canvas[data-painted]').first();
 await tile.waitFor();
 assert.ok(isDark((await samples(tile))[0]));
 assert.deepEqual(await tile.evaluate(c=>[...c.getContext('2d').getImageData(c.width/2,c.height/2,1,1).data]),[255,255,255,255]);
 await dark.click();
 await $('fit').click();
 assert.deepEqual(await samples($('stage'),probes),normal);
 await page.reload();
 await page.locator('#stage .prepared-sheet').waitFor();
 assert.equal(await dark.getAttribute('aria-pressed'),'false');
 console.log('PASS dark drawing, paper/ink/pin RGB',night[3],night[0],night[4], 'zoom, thumbnail, comparison, print, reload, restore');
 assert.deepEqual(writes,[]);
 assert.deepEqual(errors,[]);
 console.log('PASS two sheets, two PDFs, revision, keyboard, range detail, pan, fit, denial, retry, stale response, five widths, close, no writes');
}finally{referenceDetail.resolve();release();await browser.close();}
