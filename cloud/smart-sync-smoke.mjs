// Run with Revit closed. Only GETs for public static assets can reach Pages.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {resolve,extname,sep} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {chromium} from 'playwright';
import {fixture,doc,revision,issue} from './layer-fixture.mjs';
import {PDFDocument} from 'pdf-lib';

const dist=resolve(process.argv[2]||'dist'),live=process.argv.includes('--live');
const worker=(await import(pathToFileURL(resolve(dist,'_worker.js')))).default;
const origin='https://mgl-review.pages.dev',next='d'.repeat(32);
const bridge=spawn(fileURLToPath(new URL('../revit/tests/bin/Debug/net10.0/EndpointSmoke.exe',import.meta.url)),
  ['--serve'],{windowsHide:true,stdio:['ignore','pipe','inherit']});
let browser,sqlite;
try{
  const pin=await new Promise((resolve,reject)=>{
    bridge.on('error',reject);
    bridge.on('exit',()=>reject(Error('Endpoint unavailable')));
    bridge.stdout.on('data',buffer=>{
      const match=/Synthetic PIN (\d{6})/.exec(buffer.toString());
      if(match)resolve(match[1]);
    });
    setTimeout(()=>reject(Error('Endpoint startup timed out')),15000).unref();
  });
  let upload;
  const files=[];
  const ctx=await fixture({fetch:(req,env,exec)=>{
    if(upload&&new URL(req.url).pathname.endsWith('/attachments')){
      const headers=new Headers(req.headers);
      headers.set('Content-Length',upload.length);
      headers.set('Content-Type','image/png');
      req=new Request(req.url,{method:'POST',headers,body:upload});
      env.FILES.put=async(key,data)=>{files.push(data);return {size:data.length};};
    }
    return worker.fetch(req,env,exec);
  }});
  sqlite=ctx.sqlite;
  sqlite.exec("UPDATE review_prepared_pages SET sheet_number='A102'");
  const uid='11111111-2222-3333-4444-555555555555-';
  const target={model:'a'.repeat(64),view:uid+'00000001',element:uid+'0000000000000002'};
  assert.equal((await ctx.request('issues/'+issue+'/revit','owner','PUT',{version:0,target})).status,200);
  browser=await chromium.launch({channel:'msedge'});
  const context=await browser.newContext({viewport:{width:1400,height:925},serviceWorkers:'block'});
  await context.grantPermissions(['local-network-access'],{origin});
  const page=await context.newPage(),errors=[],commands=[];
  page.setDefaultTimeout(12000);
  page.on('pageerror',error=>{console.error(error);errors.push(error.message);});
  const drawings=await page.evaluate(()=>[0,24].map(dx=>{
    const c=document.createElement('canvas');
    c.width=600;c.height=800;
    const g=c.getContext('2d');
    g.fillStyle='white';g.fillRect(0,0,600,800);
    g.fillStyle='black';g.fillRect(360+dx,100,6,600);
    return c.toDataURL().split(',')[1];
  }));
  let simulateMissing=false;
  await page.routeWebSocket('**/*',ws=>ws.close());
  await context.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),p=url.pathname;
    if(url.origin==='http://127.0.0.1:47824'&&p==='/mgl-review/'){
      if(req.method()==='POST'){
        const command=req.postData().split('|')[0];
        commands.push(command);
        if(simulateMissing&&command==='open')return route.fulfill({headers:{'Access-Control-Allow-Origin':origin},body:'missing-element'});
      }
      return route.continue();
    }
    if(url.origin!==origin)return route.abort();
    // Every PDF uses the multipart protocol, whatever its size.
    if(p==='/api/pdf-uploads'&&req.method()==='POST'){
      assert.equal(url.searchParams.get('doc'),doc);
      assert.equal(req.postDataJSON().pages,2);
      return route.fulfill({json:{id:req.postDataJSON().id,partSize:8*1024**2,uploadedParts:[]}});
    }
    if(/^\/api\/pdf-uploads\/[a-f0-9]{32}\/parts\/\d+$/.test(p))return route.fulfill({json:{number:1}});
    if(p.includes('/prepared/')&&req.method()==='PUT')return route.fulfill({json:{page:1,prepared:2,total:2}});
    if(/^\/api\/pdf-uploads\/[a-f0-9]{32}\/complete$/.test(p)){
      sqlite.exec("INSERT INTO assets VALUES('new.pdf','peer',123,1,'2026-12-14');"+
        "INSERT INTO revisions VALUES('"+next+"','"+doc+"','peer','new.pdf','newhash',2,'2026-12-14');"+
        "INSERT INTO review_prepared_pages(revision,page,width,height,scale,sheet_number) VALUES('"+next+"',1,600,800,1,'A101'),('"+next+"',2,600,800,1,'A102');"+
        "UPDATE review_preview_jobs SET state='ready';");
      return route.fulfill({json:{document:doc,revision:next,pages:2}});
    }
    if(p.startsWith('/api/')){
      upload=p.endsWith('/attachments')?req.postDataBuffer():null;
      const res=await ctx.request(p.slice(5)+url.search,'peer',req.method(),!upload&&req.postData()?req.postDataJSON():undefined,req.headers().range);
      if(res.ok&&p.endsWith('/fit.png'))return route.fulfill({contentType:'image/png',body:Buffer.from(drawings[Number(p.includes(next+'/prepared/2'))],'base64')});
      return route.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body:Buffer.from(await res.arrayBuffer())});
    }
    if(req.method()!=='GET')return route.abort();
    if(live)return route.continue();
    const file=resolve(dist,p.startsWith('/projects/')?'index.html':'.'+p);
    if(!file.startsWith(dist+sep))return route.abort();
    const data=await readFile(file).catch(()=>null);
    if(!data)return route.fulfill({status:404});
    const types={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.svg':'image/svg+xml'};
    return route.fulfill({contentType:types[extname(file)],body:data});
  });
  const ui=id=>page.locator('#'+id);
  await page.goto(origin+'/projects/'+doc+'?issue='+issue);
  await ui('detail').locator('.revit-open').waitFor();
  assert.deepEqual(commands,[]);
  await ui('myWork').click();
  await page.locator('.work-sidebar [data-smart-sync]').click();
  await ui('syncPin').fill(pin);
  await ui('syncForm').getByRole('button').click();
  await ui('syncActive').waitFor().catch(async error=>{console.error(await ui('syncMessage').textContent());throw error;});
  await page.locator('[data-close=syncDialog]').click();
  await page.locator('[data-close=workDialog]').click();
  // Pan ignores clicks on saved corrections. Use Select to follow the linked pin.
  await page.locator('[data-tool="select"]').click();
  const mark=page.locator('#overlay [data-issue="'+issue+'"]').first();
  const reopen=async()=>mark.evaluate(node=>node.dispatchEvent(new MouseEvent('click',{bubbles:true})));
  await reopen();
  await page.getByText('Selected in Revit 2024',{exact:true}).waitFor();
  assert(commands.includes('open'));
  await ui('photoDialog').waitFor();
  assert.equal(files.length,0);
  await ui('photoSubmit').click();
  assert.equal(files.length,0);
  await ui('photoNote').fill('Засварыг шалгав');
  await ui('photoSubmit').click();
  await ui('photoDialog').waitFor({state:'hidden'}).catch(async error=>{console.error(await ui('photoMessage').innerText());throw error;});
  assert.equal(files.length,1);
  const saved=await (await ctx.request('issues/'+issue)).json();
  assert.equal(saved.evidence_attachment,saved.attachments[0].id);
  assert.equal(saved.status,'pending_approval');
  assert.equal(saved.history.at(-1).note,'Засварыг шалгав');
  simulateMissing=true;
  await reopen();
  await page.locator('#detail .revit-status[data-warning=true]').waitFor();
  assert.match(await page.locator('#detail .revit-status').innerText(),/олдсонгүй/);
  await page.locator('#detail [data-smart-sync]').click();
  await ui('syncStop').click();
  await page.locator('[data-close=syncDialog]').click();
  console.log('PASS opt-in, real HTTP pairing, navigation, PNG preview, confirmation, versioned evidence and broken link');
  const pdf=await PDFDocument.create();
  pdf.addPage([600,800]);pdf.addPage([600,800]);
  await ui('upload').click();
  await ui('pdf').setInputFiles({name:'reordered.pdf',mimeType:'application/pdf',buffer:Buffer.from(await pdf.save())});
  await ui('uploadSubmit').click();
  await ui('revisionCheck').waitFor().catch(async error=>{console.error(await ui('uploadMessage').textContent(),await ui('toast').textContent());throw error;});
  await page.locator('#checkAfter canvas').waitFor();
  assert.equal(await ui('checkSheet').inputValue(),'2');
  assert.match(await ui('checkResult').innerText(),/өөрчлөгдсөн/);
  await ui('checkSheet').selectOption('1');
  await ui('checkResult').getByText(/ялгаа илрээгүй/).waitFor();
  await page.setViewportSize({width:375,height:780});
  assert(await ui('revisionCheck').evaluate(el=>el.scrollWidth<=el.clientWidth));
  await ui('checkShow').click();
  await ui('detail').locator('.revit-open').waitFor();
  assert.equal(commands.filter(c=>c==='open').length,2);
  assert.equal(sqlite.prepare('SELECT status FROM issues').get().status,'pending_approval');
  assert.deepEqual(errors,[]);
  console.log('PASS uploaded revision, reordered sheet, changed/unchanged crop, manual page, narrow layout and no approval');
}finally{
  await browser?.close();
  sqlite?.close();
  bridge.kill();
}
