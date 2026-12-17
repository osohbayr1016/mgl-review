// Synthetic PDF and in-memory accounts. Only GET static assets can go to Pages.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve,sep,extname} from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright';
import {fixture,doc,drawing} from './layer-fixture.mjs';
import {PDFDocument,rgb,moveTo,lineTo,stroke,clip,endPath,rectangle,pushGraphicsState,popGraphicsState} from 'pdf-lib';

const root = resolve(process.argv[2] || 'dist'), live = process.argv.includes('--live');
const worker = (await import(pathToFileURL(resolve(root,'_worker.js')))).default;
const {request,sqlite,hits} = await fixture(worker,drawing('/OC /A BDC 120 200 m 220 200 l 170 150 m 170 250 l S EMC\n'));
const origin = 'https://mgl-review.pages.dev', calls = [], errors = [];
const browser = await chromium.launch({channel:'msedge'});
let connected = process.argv.includes('--listener');
try {
  const context = await browser.newContext({viewport:{width:1440,height:935},hasTouch:true,serviceWorkers:'block'});
  await context.grantPermissions(['local-network-access'],{origin});
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror',e=>{errors.push(e.message);console.error(e);});
  await page.routeWebSocket('**/*',ws=>ws.close());
  await context.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),p=url.pathname;
    if(url.origin!==origin) {
      if (p==='/mgl-review/') {
        if(req.method()==='POST')calls.push(req.postData());
        if(connected&&url.origin==='http://127.0.0.1:47824')return route.continue();
      }
      return route.abort();
    }
    if(p.startsWith('/api/')){
      const response=await request(p.slice(5)+url.search,'peer',req.method(),
        req.postData()?req.postDataJSON():undefined,req.headers().range);
      return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:Buffer.from(await response.arrayBuffer())});
    }
    if(req.method()!=='GET')return route.abort();
    if(live)return route.continue();
    const file=resolve(root,p.startsWith('/projects/')?'index.html':'.'+p);
    if(!file.startsWith(root+sep))return route.abort();
    const types={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.svg':'image/svg+xml'};
    const data=await readFile(file).catch(()=>null);
    if(!data)return route.fulfill({status:404});
    return route.fulfill({contentType:types[extname(file)],body:data});
  });
  await page.goto(origin+'/projects/'+doc);
  await page.locator('#stage .prepared-sheet').waitFor();
  assert.equal(hits.range,0);
  const card = page.locator('.pdf-pick'),title = card.locator('strong');
  const button = name=>card.getByRole('button',{name,exact:true});
  async function xy(x,y){
    const box = await page.locator('#overlay').boundingBox();
    return [box.x+x*box.width,box.y+y*box.height];
  }
  await page.mouse.move(...await xy(.2,.2));
  await page.mouse.down();await page.mouse.move(...await xy(.24,.26),{steps:5});await page.mouse.up();
  assert.equal(await card.count(),0);
  const pan=page.locator('[data-tool="pan"]'),select=page.locator('[data-tool="select"]');
  assert.equal(await pan.getAttribute('aria-pressed'),'true');
  await page.mouse.click(...await xy(.2,.2));
  const [x,y]=await xy(.601,.403);
  await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+2,y+1);await page.mouse.up();
  await page.touchscreen.tap(...await xy(.2,.2));
  assert.equal(await page.locator('.pdf-pick,.pdf-hit').count(),0,'Pan must ignore clicks and tiny drags');
  assert.equal(hits.range,0,'Pan must not load PDF objects');
  await select.click();
  await page.mouse.click(...await xy(.2,.2));
  await card.locator('strong:not(:text("Selecting"))').waitFor();
  assert.equal(await title.textContent(),'PDF shape');
  assert.equal(await page.locator('.pdf-hit path').count(),1);
  await card.getByText('Layer · Walls').waitFor();
  assert.equal(calls.length,0);
  if(connected) {
    await button('Open in Revit').click();
    await button('Find elements').click();
    await button('Railing').click();
    await card.getByText('Selected in Revit 2024').waitFor();
    assert(calls.some(c=>c.startsWith('locate|')&&c.endsWith('|75000')));
    assert(calls.some(c=>c.startsWith('open|')));
    await button('Open sheet A-101').click();
    await card.getByText('Opened in Revit 2024').waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('button',{name:'Select PDF object for Revit'}).click();
    await page.mouse.click(...await xy(.24,.22));
    await button('Open in Revit').click();
    await button('Railing').waitFor();
    assert.equal(await card.locator('select').count(),0);
    console.log('PASS loopback sheet matching, selection, open sheet and mapping reuse');
  }
  await pan.click();
  assert.equal(await card.count(),0);
  await page.mouse.click(...await xy(.2,.2));
  assert.equal(await page.locator('.pdf-pick,.pdf-hit').count(),0);
  await page.keyboard.press('s');
  const priorCalls=calls.length;
  await page.mouse.click(...await xy(.601,.403));
  await card.getByText('PDF line',{exact:true}).waitFor();
  const highlight=page.locator('.pdf-hit path');
  assert.equal(await highlight.getAttribute('d'),'M360 220 L360 420');
  assert.equal(await page.locator('.pdf-hit circle,.draft-shape,.selection-overlay rect').count(),0);
  await button('Next object · 1 of 2').click();
  assert.equal(await highlight.getAttribute('d'),'M260 320 L460 320');
  assert.equal(calls.length,priorCalls);
  if(connected) {
    await button('Open in Revit').click();
    await button('Railing').waitFor();
    assert(calls.slice(priorCalls).some(c=>c.startsWith('locate|')&&c.endsWith('|400000|75000')));
    connected=false;
  }
  await page.keyboard.press('Escape');
  assert.equal(await highlight.count(),0);
  await page.keyboard.press('v');
  await page.mouse.click(...await xy(.2,.65)); // Hidden OCG
  await title.getByText('Sheet point',{exact:true}).waitFor();
  assert.equal(await highlight.count(),0);
  await card.getByText(/No object here/).waitFor();
  await button('Open in Revit').click();
  const guide=page.getByRole('dialog',{name:'Revit-тэй холбох'});
  await guide.getByRole('button',{name:'Live Bridge татах'}).waitFor();
  assert.equal(await guide.getByText('Revit 2024').getAttribute('href'),'mglreview-revit-2024://launch');
  await page.keyboard.press('Escape');
  await guide.waitFor({state:'detached'});
  await button('Retry').waitFor();
  await button('Live Bridge · Суулгах заавар').click();
  await guide.getByRole('button',{name:'Хаах'}).click();
  await button('Clear PDF selection').click();
  await page.locator('#rotate').evaluate(b=>b.click());
  await page.waitForFunction(()=>!document.querySelector('#sheetFrame.turning-sheets'));
  await page.mouse.click(...await xy(.8,.2));
  await card.getByText('PDF shape').waitFor();
  await page.keyboard.press('Escape');
  await page.keyboard.press('s');
  await page.mouse.click(...await xy(.8,.2));
  await card.getByText('PDF shape').waitFor();
  await page.keyboard.press('+');
  await page.mouse.click(...await xy(.66,.6));
  await card.getByText('PDF line',{exact:true}).waitFor();
  assert.equal(await highlight.getAttribute('d'),'M360 220 L360 420');
  await page.keyboard.press('Escape');
  console.log('PASS Pan without picking, Select, Revit, hidden layer, rotation, CropBox, UserUnit, keyboard, offline launch links');

  const pin=page.locator('#overlay [data-issue] circle').first();
  const panel=page.locator('#reviewPanel');
  const pinCenter=async()=>{
    const box=await pin.boundingBox();
    return [box.x+box.width/2,box.y+box.height/2];
  };
  await page.mouse.click(...await pinCenter());
  await page.touchscreen.tap(...await pinCenter());
  await page.keyboard.down('Shift');await page.mouse.click(...await pinCenter());await page.keyboard.up('Shift');
  assert.equal(await panel.getAttribute('data-view'),'list');
  assert.equal(await page.locator('#overlay .layer-selected,.pdf-pick,.pdf-hit').count(),0);
  await page.keyboard.press('+');
  const [px,py]=await pinCenter();
  await page.mouse.move(px,py);await page.mouse.down();await page.mouse.move(px-45,py-45,{steps:5});await page.mouse.up();
  const [afterX,afterY]=await pinCenter();
  assert(Math.hypot(afterX-px,afterY-py)>35,'Pan drag starting on a saved pin should move the sheet');
  assert.equal(await panel.getAttribute('data-view'),'list');
  await select.click();
  await page.touchscreen.tap(...await pinCenter());
  await page.locator('#reviewPanel[data-view="detail"]').waitFor();
  console.log('PASS Pan click, touch, Shift-click and drag over a saved pin, Select to open');

  const pdf = await PDFDocument.create(),sheet = pdf.addPage([400,300]);
  sheet.drawLine({start:{x:10,y:200},end:{x:240,y:200},thickness:1});
  sheet.drawText('Roof',{x:30,y:120,size:20});
  const image = await pdf.embedPng('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=');
  sheet.drawImage(image,{x:310,y:10,width:80,height:80});
  sheet.drawCircle({x:300,y:240,size:30,color:rgb(.1,.1,.8)});
  const plan=pdf.addPage([400,300]);
  plan.drawRectangle({x:0,y:0,width:400,height:300,color:rgb(1,1,1)});
  // CAD exporters batch independent strokes into one paint operation.
  plan.pushOperators(moveTo(20,220),lineTo(180,220),lineTo(180,140),
    moveTo(20,218),lineTo(170,218),moveTo(100,260),lineTo(100,190),stroke());
  plan.drawLine({start:{x:20,y:219},end:{x:160,y:219},thickness:.5});
  plan.pushOperators(pushGraphicsState(),rectangle(0,0,300,300),clip(),endPath(),
    moveTo(200,150),lineTo(390,150),stroke(),popGraphicsState());
  plan.drawRectangle({x:15,y:10,width:250,height:100,borderWidth:1,borderColor:rgb(0,0,0)});
  plan.drawRectangle({x:280,y:200,width:80,height:60,color:rgb(1,1,1)});
  plan.drawCircle({x:335,y:63,size:25,borderColor:rgb(0,0,0),borderWidth:1});
  const tiled=pdf.addPage([400,300]);
  for(let x=0;x<400;x+=100)for(let y=0;y<300;y+=100){
    tiled.drawImage(image,{x,y,width:100,height:100});
  }
  const picked = await page.evaluate(async data=>{
    const {pickPDFObject} = await import('/static/pdf-pick.mjs');
    const url = performance.getEntriesByType('resource').map(x=>x.name).find(p=>p.endsWith('/pdf.min.mjs'));
    const {OPS,getDocument,GlobalWorkerOptions} = await import(url);
    GlobalWorkerOptions.workerSrc = url.replace('/pdf.min.mjs','/pdf.worker.min.mjs');
    const task = getDocument({data:new Uint8Array(data)});
    const pdf = await task.promise;
    try{
      const page = await pdf.getPage(1),cfg = await pdf.getOptionalContentConfig();
      const result=[];
      for(const [x,y] of [[90,100],[40,175],[350,250],[300,60],[10,290]]){
        const item=await pickPDFObject(page,OPS,cfg,{x:x/400,y:y/300},1,new AbortController().signal);
        result.push(item?.label??null);
      }
      const plan=await pdf.getPage(2);
      async function at(x,y,zoom=1){
        const hit=await pickPDFObject(plan,OPS,cfg,{x:x/400,y:y/300},zoom,new AbortController().signal);
        return hit ? {label:hit.label,path:hit.d.trim(),others:hit.alternatives?.map(h=>h.d.trim())??[]} : null;
      }
      const tile=await pickPDFObject(await pdf.getPage(3),OPS,cfg,{x:.48,y:.33},1,new AbortController().signal);
      return {result,tile,near:await at(60,80.1),cross:await at(100,80),end:await at(180,130),arc:await at(360,237),
        misses:[await at(60,76,3),await at(350,150),await at(50,230),await at(320,70),await at(335,237)]};
    }finally{await task.destroy();}
  },Array.from(await pdf.save()));
  assert.equal(picked.arc.label,'PDF curve');
  assert.match(picked.arc.path,/ C/);
  assert.deepEqual(picked.result,['PDF line','PDF text · Roof','PDF image','PDF shape',null]);
  assert.equal(picked.near.path,'M20 80 L180 80');
  assert.equal(picked.end.path,'M180 80 L180 160');
  assert([picked.cross.path,...picked.cross.others].includes('M100 40 L100 110'));
  assert([picked.cross.path,...picked.cross.others].includes('M20 80 L180 80'));
  assert(picked.misses.every(hit=>hit===null));
  assert.deepEqual(picked.tile,{raster:true});
  const traced=await page.evaluate(async()=>{
    const {pickRaster}=await import('/static/raster-pick.mjs');
    const paper=document.createElement('div');
    paper.className='sheet-paper';
    const tiles=document.createElement('div');
    tiles.className='sheet-tiles';
    paper.append(tiles);document.body.append(paper);
    try{
      for(const x of [0,200]){
        const canvas=document.createElement('canvas');
        canvas.width=400;canvas.height=600;
        Object.assign(canvas.style,{left:x+'px',top:'0px',width:'200px',height:'300px'});
        const ctx=canvas.getContext('2d');
        ctx.fillStyle='white';ctx.fillRect(0,0,400,600);
        ctx.fillStyle='black';ctx.fillRect(180-2*x,300,440,2);
        tiles.append(canvas);
      }
      const line=pickRaster(paper,{width:400,height:300},{x:.5,y:.5},1);
      const blank=pickRaster(paper,{width:400,height:300},{x:.4,y:.2},1);
      return {line,blank};
    }finally{paper.remove();}
  });
  assert.equal(traced.line.label,'Image line');
  assert(Math.abs(traced.line.anchor.y-.5)<.004);
  const [from,,to]=traced.line.d.match(/-?[\d.]+/g).map(Number);
  assert(Math.abs(to-from)>400,'Line should cross the tile boundary');
  assert.equal(traced.blank,undefined);
  // The real worker stops at 750,000 operations. A second pick on that sheet
  // must not restart a costly read, and adjacent sheets must stay selectable.
  const complex=await PDFDocument.create();
  const heavy=complex.addPage([400,300]);
  heavy.node.addContentStream(complex.context.register(complex.context.flateStream('q Q\n'.repeat(375001))));
  complex.addPage([400,300]).drawLine({start:{x:20,y:150},end:{x:380,y:150}});
  const limit=await page.evaluate(async bytes=>{
    const renderer=await import('/static/browser-pdf.mjs');
    const file=new File([new Uint8Array(bytes)],'limit.pdf');
    let reads=0;
    const slice=file.slice.bind(file);
    file.slice=(...args)=>{reads++;return slice(...args);};
    const id='pick-limit';
    await renderer.manifest(id,{bytes:file.size,total_pages:2},file);
    const pick=number=>renderer.pickObject(id,number,{x:.5,y:.5},1,new AbortController().signal);
    const first=await pick(1),before=reads,second=await pick(1);
    return {first,second,before,after:reads,adjacent:(await pick(2))?.label};
  },Array.from(await complex.save()));
  assert.equal(limit.first?.raster,true);
  assert.equal(limit.second?.raster,true);
  assert(limit.before>0 && limit.before===limit.after);
  assert.equal(limit.adjacent,'PDF line');
  console.log('PASS worker limit, no repeated read, adjacent vector sheet');
  assert.deepEqual(errors,[]);
  console.log('PASS nearest edge, crossing choices, clip, fill, text, curve, standalone image, tiled image and blank point',hits);
}finally{await browser.close();sqlite.close();}
