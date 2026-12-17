// Local PDFium + synthetic D1. --live only reads the published viewer.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {resolve, sep, extname} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL, fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {PDFDocument} from 'pdf-lib';
import {fixture, doc, revision, issue} from './layer-fixture.mjs';
import {readPreparedPage} from './prepared-pages.mjs';

const root = resolve(process.argv[2] || 'dist'), live = process.argv.includes('--live');
const worker = (await import(pathToFileURL(resolve(root,'_worker.js')))).default;
const pdf = await PDFDocument.create();
for (const code of ['A-101','A-102','']) {
  const page = pdf.addPage([1000,700]);
  page.drawText('S-999',{x:410,y:300,size:28});
  if (!code) continue;
  page.drawText(code === 'A-101' ? 'Ground Floor Plan' : 'Roof Plan',{x:806,y:74,size:15});
  page.drawText(code,{x:825,y:26,size:22});
}
// Older revisions may have no indexed label, even on a text-based sheet.
for (const number of [false,true]) {
  const page=pdf.addPage([1000,700]);
  page.drawText(number?'Levels 6-11 Plan':'ROOF PLAN',{x:80,y:644,size:16});
  page.drawText('M 1 : 100',{x:80,y:624,size:10});
  if (number) page.drawText('Drawing number: A+L401',{x:808,y:38,size:10});
}
const pages=pdf.getPageCount();
const bytes = await pdf.save();
const archive=await readFile(resolve(root,'api/revit/MglReviewBridge.zip'));
const {request,sqlite,hits} = await fixture({fetch:(req,env,ctx)=>{
  env.ASSETS={fetch:async asset=>{
    assert.equal(new URL(asset.url).pathname,'/api/revit/MglReviewBridge.zip');
    return new Response(archive,{headers:{'Content-Type':'application/zip'}});
  }};
  return worker.fetch(req,env,ctx);
}},Buffer.from(bytes));
const reservation = createServer().listen(0,'127.0.0.1');
await once(reservation,'listening');
const port = reservation.address().port;
await new Promise(done=>reservation.close(done));
const base = 'http://127.0.0.1:'+port;
const cwd = fileURLToPath(new URL('../',import.meta.url));
const native = spawn(process.env.MGL_RENDER_PYTHON || 'python',['cloud/native-render/server.py'],{
  cwd,windowsHide:true,env:{...process.env,PYTHONPATH:cwd,RENDER_PORT:String(port)},stdio:['ignore','inherit','inherit']
});
let browser;
try {
  for (let i=0;;i++) {
    try { if ((await fetch(base+'/health',{method:'HEAD'})).headers.get('X-Review-Sheet-Names')==='1') break; }
    catch {}
    assert(i<50 && native.exitCode===null);
    await delay(100);
  }
  assert.equal((await fetch(base+'/source/'+revision+'?offset=0&total='+bytes.length,{method:'PUT',body:bytes})).status,204);
  sqlite.exec(`UPDATE revisions SET pages=${pages} WHERE id='${revision}'`);
  for (let page=1;page<=pages;page++) {
    const options = {method:'POST',body:JSON.stringify({pages,page})};
    const {name,width,height,scale} = await readPreparedPage(await fetch(base+'/prepare/'+revision,options));
    assert.deepEqual(name, [null,{number:'A-101',title:'Ground Floor Plan'},{number:'A-102',title:'Roof Plan'}][page]??null);
    assert.deepEqual(await (await fetch(base+'/sheet-name/'+revision,options)).json(),name);
    sqlite.prepare('INSERT OR REPLACE INTO review_prepared_pages(revision,page,width,height,scale,sheet_number,sheet_title) VALUES(?,?,?,?,?,?,?)')
      .run(revision,page,width,height,scale,name?.number??'',name?.title??'');
  }
  console.log('PASS native preparation, names-only backfill and unnamed drawing');
  const origin = 'https://mgl-review.pages.dev', errors = [];
  // Intercept every desktop request. The active view is deliberately not the roof.
  const plan='00000001-2222-3333-4444-555555555555-12345678', roof=plan.slice(0,-1)+'9';
  const calls=[],probes=[];
  let bridgeState='',signedIn=true;
  let model='f'.repeat(64), planTitle='Ground Floor Plan';
  browser = await chromium.launch({channel:process.env.PLAYWRIGHT_BROWSER_CHANNEL || (process.platform==='win32'?'msedge':undefined)});
  const context = await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:'block'});
  await context.grantPermissions(['local-network-access'],{origin});
  const tab = await context.newPage();
  tab.setDefaultTimeout(9000);
  tab.on('pageerror',e=>errors.push(e.message));
  await tab.routeWebSocket('**/*',ws=>ws.close());
  await context.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),p=url.pathname;
    if (p==='/mgl-review/' && req.method()==='POST') probes.push(url.port);
    if (url.origin==='http://127.0.0.1:47824' && p==='/mgl-review/' && req.method()==='POST') {
      const command=req.postData();
      calls.push(command);
      if (bridgeState==='offline') return route.abort();
      if (bridgeState==='upgrade') return route.fulfill({status:400,headers:{'Access-Control-Allow-Origin':origin}});
      const body=command==='sheets' ? bridgeState || ['sheets|'+model,roof+'|A102|Roof Plan|0',plan+'|A-101|'+planTitle+'|1'].join('\n')
        : command==='model' ? bridgeState || model
        : command.startsWith('locate|') ? 'matches' : 'opened';
      return route.fulfill({body,headers:{'Access-Control-Allow-Origin':origin}});
    }
    if (url.origin!==origin || req.method()!=='GET') return route.abort();
    if (p.startsWith('/api/')) {
      const actor=!signedIn && p.endsWith('.zip')?'guest':'peer';
      const response=await request(p.slice(5)+url.search,actor,'GET',undefined,req.headers().range);
      return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:Buffer.from(await response.arrayBuffer())});
    }
    if(live)return route.continue();
    const file=resolve(root,p.startsWith('/projects/')?'index.html':'.'+p);
    if(!file.startsWith(root+sep))return route.abort();
    const types={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.svg':'image/svg+xml'};
    const data=await readFile(file).catch(()=>null);
    return data?route.fulfill({contentType:types[extname(file)],body:data}):route.fulfill({status:404});
  });
  await tab.goto(origin+'/projects/'+doc);
  await tab.locator('#stage .prepared-sheet').waitFor();
  assert.deepEqual(await tab.locator('#pageList .sheet-title').allTextContents(),['Ground Floor Plan','Roof Plan']);
  assert.equal(await tab.locator('#pageList [data-page="3"]').textContent(),'3');
  for (const key of ['roof','a102']) {
    await tab.fill('#search',key);
    assert.equal(await tab.locator('#searchResults button').textContent(),'Sheet 2 · A-102 · Roof Plan');
  }
  await tab.click('#searchResults button');
  await tab.locator('#pageList [data-page="2"][aria-current="page"]').waitFor();
  await tab.fill('#search','');
  assert.equal(await tab.locator('#searchResults button').count(),0);
  assert.equal(hits.range+hits.full,0);
  assert.deepEqual(errors,[]);
  console.log('PASS Edge thumbnail names, fallback, instant number/title lookup and navigation without original reads');

  const card=tab.locator('.pdf-pick'), select=card.locator('select');
  const button=name=>card.getByRole('button',{name,exact:true});
  async function pick(number) {
    await tab.locator('#pageList [data-page="'+number+'"]').click();
    await tab.locator('#stage[data-sheet="'+number+'"]').waitFor();
    await tab.getByRole('button',{name:'Select PDF object for Revit'}).click();
    await tab.locator('#overlay').click();
    await button('Open in Revit').waitFor();
  }
  await pick(2);
  assert.deepEqual(calls,[]);
  await button('Open in Revit').click();
  await card.getByText('Opened in Revit 2024 · A102 · Roof Plan').waitFor();
  assert.deepEqual(calls.splice(0),['sheets','view|'+model+'|'+roof]);
  assert.equal(await select.count(),0);
  await button('Find elements').click();
  await button('Open sheet A102').waitFor();
  assert(calls.shift().startsWith('locate|'+model+'|'+roof+'|'));
  await button('Change sheet').click();
  await select.waitFor();
  assert.deepEqual(await select.locator('option').allTextContents(),
    ['Choose the matching sheet','2024 · A-101 · Ground Floor Plan','2024 · A102 · Roof Plan']);
  await select.selectOption({label:'2024 · A-101 · Ground Floor Plan'});
  await button('Open sheet').click();
  await card.getByText('Opened in Revit 2024 · A-101 · Ground Floor Plan').waitFor();
  assert.deepEqual(calls.splice(0),['sheets','view|'+model+'|'+plan]);
  await pick(2);
  await button('Open in Revit').click();
  await button('Change sheet').waitFor();
  assert.deepEqual(calls.splice(0),['sheets','view|'+model+'|'+plan]);
  model='e'.repeat(64);
  await pick(2);
  await button('Open in Revit').click();
  await card.getByText(/Төсөл эсвэл хуудас өөрчлөгдсөн/).waitFor();
  assert.equal(await select.inputValue(),'');
  assert.deepEqual(calls.splice(0),['sheets']);
  await pick(3);
  await button('Open in Revit').click();
  await card.getByText(/Хуудсыг таньж чадсангүй/).waitFor();
  assert(await button('Open sheet').isDisabled());
  assert.deepEqual(calls.splice(0),['sheets']);
  await pick(1);
  await button('Open in Revit').click();
  await button('Change sheet').waitFor();
  assert.deepEqual(calls.splice(0),['sheets','view|'+model+'|'+plan]);
  planTitle='Floor Details';
  await pick(1);
  await button('Open in Revit').click();
  await card.getByText(/гарчиг зөрж/).waitFor();
  assert(await button('Open sheet').isDisabled());
  assert.deepEqual(calls.splice(0),['sheets']);
  assert.deepEqual(errors,[]);
  console.log('PASS automatic sheet navigation, element lookup, manual override, model change, unnamed page and title conflict with a simulated bridge');

  planTitle='Гал тогоо';
  sqlite.prepare('UPDATE review_prepared_pages SET sheet_title=? WHERE revision=? AND page=1').run('ГАЛ ТОГОО',revision);
  await tab.reload();
  await tab.locator('#stage .prepared-sheet').waitFor();
  await pick(1);
  bridgeState='offline';
  await button('Open in Revit').click();
  const guide=tab.locator('dialog.bridge-guide[open]');
  const download=guide.getByRole('button',{name:'Live Bridge татах'});
  const instructions=guide.locator('.bridge-instructions');
  async function checkDownloadLayout() {
    const panel=await guide.boundingBox(), button=await download.boundingBox();
    assert(button.height>=50 && button.width>=panel.width*.8);
    assert(Math.abs(button.x+button.width/2-panel.x-panel.width/2)<1);
    assert.equal(await instructions.evaluate(d=>d.open),false);
    assert.equal(await guide.locator('li:visible').count(),0);
    assert.doesNotMatch(await guide.innerText(),/MglReviewBridge\.zip|холбогдсонгүй|Install\.ps1/);
    console.log('Download layout',panel.width,panel.height,button.width,button.height);
  }
  await download.waitFor();
  await checkDownloadLayout();
  if(process.env.MGL_GUIDE_SCREENSHOT) await guide.screenshot({path:process.env.MGL_GUIDE_SCREENSHOT});
  const stepsToggle=guide.getByText('Суулгах заавар',{exact:true});
  await stepsToggle.click();
  assert.equal(await guide.locator('li:visible').count(),5);
  await stepsToggle.click();
  signedIn=false;
  await download.click();
  await guide.getByText(/дахин нэвтэрч/).waitFor();
  assert.equal(await instructions.evaluate(d=>d.open),false);
  signedIn=true;
  const [file]=await Promise.all([tab.waitForEvent('download'),download.click()]);
  assert.equal(file.suggestedFilename(),'MglReviewBridge.zip');
  assert.deepEqual(await readFile(await file.path()),archive);
  await guide.getByText(/Ctrl \+ J/).waitFor();
  assert.equal(await guide.locator('li:visible').count(),5);
  assert.match(await guide.innerText(),/Extract All[\s\S]*Install\.ps1.*Run with PowerShell/);
  console.log('PASS guided install, expired Review session, retry and exact protected ZIP bytes');
  assert.deepEqual(calls.splice(0),['sheets']);
  probes.length=0;
  // Exercise the link handler without invoking an installed Autodesk program.
  const launch=guide.getByRole('link',{name:'Revit 2024'});
  await launch.evaluate(link=>link.addEventListener('click',e=>e.preventDefault(),{once:true}));
  await launch.click();
  await button('Stop waiting').waitFor();
  bridgeState='no-model';
  await tab.waitForResponse(r=>r.url().includes(':47824/mgl-review/') && r.request().method()==='POST');
  await card.getByText(/File → Open → Project/).waitFor();
  assert.equal(await guide.count(),0);
  bridgeState='';
  await card.getByText('Opened in Revit 2024 · A-101 · Гал тогоо').waitFor();
  assert.deepEqual(calls.splice(0),['sheets','sheets','view|'+model+'|'+plan]);
  assert.deepEqual(probes,['47824','47824','47824']);
  await pick(3);
  await button('Open in Revit').click();
  await card.getByRole('searchbox',{name:'Search Revit sheets'}).fill('гал то');
  assert.match(await select.locator('option:checked').textContent(),/Гал тогоо/);
  assert.deepEqual(calls.splice(0),['sheets']);
  await button('Open sheet').click();
  await card.getByText('Opened in Revit 2024 · A-101 · Гал тогоо').waitFor();
  assert.deepEqual(calls.splice(0),['view|'+model+'|'+plan]);
  await pick(1);
  bridgeState='no-model';
  await button('Open in Revit').click();
  await button('Stop waiting').click();
  await button('Retry').click();
  await button('Stop waiting').waitFor();
  await button('Clear PDF selection').click();
  bridgeState='';
  await delay(2800);
  assert.deepEqual(calls.splice(0),['sheets','sheets']);
  await pick(1);
  bridgeState='offline';
  await context.clearPermissions();
  await context.grantPermissions([],{origin});
  await button('Open in Revit').click();
  await card.getByText(/Site settings/).waitFor();
  assert.equal(await guide.count(),0);
  await context.grantPermissions(['local-network-access'],{origin});
  bridgeState='';
  await button('Retry').click();
  await card.getByText('Opened in Revit 2024 · A-101 · Гал тогоо').waitFor();
  assert.deepEqual(errors,[]);
  console.log('PASS launch wait, Cyrillic sheet, manual search, cancellation, local network denial and retry');
  calls.length=0;
  await pick(4);
  await button('Open in Revit').click();
  await card.getByText('Opened in Revit 2024 · A102 · Roof Plan').waitFor();
  assert.deepEqual(calls.splice(0),['sheets','view|'+model+'|'+roof]);
  assert.equal(await select.count(),0);
  bridgeState='sheets|'+model+'\n'+plan+'|A+L401|Levels 6-10 Plan|0';
  await pick(5);
  await button('Open in Revit').click();
  await card.getByText(/Levels 6-11 Plan/).waitFor();
  await card.getByText(/Levels 6-10 Plan/).waitFor();
  assert.equal(await select.count(),0);
  assert.deepEqual(calls.splice(0),['sheets']);
  await button('Баталгаажуулж нээ').click();
  await card.getByText('Opened in Revit 2024 · A+L401 · Levels 6-10 Plan').waitFor();
  assert.deepEqual(calls.splice(0),['view|'+model+'|'+plan]);
  assert.deepEqual(errors,[]);
  console.log('PASS printed heading without metadata, conflict comparison and one-click confirmation');
  await pick(1);
  bridgeState='busy';
  await button('Open in Revit').click();
  await card.getByText(/Revit завгүй/).waitFor();
  assert.equal(await guide.count(),0);
  bridgeState='sheets|'+model;
  await button('Retry').click();
  await card.getByText(/Project Browser → Sheets/).waitFor();
  assert.equal(await guide.count(),0);
  bridgeState='upgrade';
  await button('Retry').click();
  await guide.getByText('Шинэчлэх заавар',{exact:true}).click();
  await guide.getByText(/Install.ps1 -Update/).first().waitFor();
  assert.equal(await guide.locator('.revit-launch').count(),0);
  bridgeState='';
  await guide.getByRole('button',{name:'Дахин холбогдох'}).click();
  await card.getByText('Opened in Revit 2024 · A-101 · Гал тогоо').waitFor();
  assert.deepEqual(calls.splice(0),['sheets','sheets','sheets','sheets','view|'+model+'|'+plan]);
  console.log('PASS busy, empty sheets and outdated bridge have distinct guidance and successful retry');

  const target={model,view:plan,element:roof};
  assert.equal((await request('issues/'+issue+'/revit','owner','PUT',{version:0,target})).status,200);
  await tab.goto(origin+'/projects/'+doc+'?issue='+issue);
  const detail=tab.locator('#detail');
  bridgeState='offline';
  await detail.locator('.revit-open').click();
  await download.waitFor();
  await tab.setViewportSize({width:390,height:650});
  await checkDownloadLayout();
  if(process.env.MGL_GUIDE_SCREENSHOT) await guide.screenshot({path:process.env.MGL_GUIDE_SCREENSHOT+'.mobile.png'});
  assert(await guide.evaluate(d=>d.scrollWidth<=d.clientWidth && d.clientHeight<=innerHeight));
  await stepsToggle.click();
  await guide.getByText('Холбогдохгүй байвал',{exact:true}).click();
  await guide.getByText(/Суулгах эрх/).waitFor();
  assert(await guide.evaluate(d=>d.scrollWidth<=d.clientWidth && d.clientHeight<=innerHeight));
  await tab.setViewportSize({width:1440,height:900});
  bridgeState='no-model';
  await guide.getByRole('button',{name:'Дахин холбогдох'}).click();
  await detail.getByText(/File → Open → Project/).waitFor();
  assert.equal(await guide.count(),0);
  bridgeState='a'.repeat(64);
  await detail.getByRole('button',{name:'Дахин оролдох'}).click();
  await detail.getByText(/Өөр төсөл идэвхтэй/).waitFor();
  bridgeState='';
  await detail.getByRole('button',{name:'Дахин оролдох'}).click();
  await detail.getByText('Selected in Revit 2024').waitFor();
  assert.deepEqual(calls.splice(0),['model','model','model','model','open|'+model+'|'+plan+'|'+roof]);
  assert.deepEqual(errors,[]);
  console.log('PASS linked correction guide, missing and wrong project, exact target on retry');
} finally {
  await browser?.close();
  native.kill();
  sqlite.close();
}
