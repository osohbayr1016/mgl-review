// All uploads stay on loopback. --live checks public viewer bytes against the staged build.
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFileSync,readdirSync} from 'node:fs';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {resolve,extname,sep} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {PDFDocument,rgb} from 'pdf-lib';
import {chromium} from 'playwright';
import {digest} from './http.mjs';
import {prepareDueRevision} from './prepared-pages.mjs';

const {Miniflare}=createRequire(import.meta.url)(process.env.MINIFLARE_PATH||'miniflare');
const root=resolve(process.argv[2]||'dist'),repo=fileURLToPath(new URL('../',import.meta.url));
const types={'.html':'text/html','.mjs':'text/javascript','.js':'text/javascript','.css':'text/css',
  '.wasm':'application/wasm','.json':'application/json','.svg':'image/svg+xml'};
const published=new Map();
if(process.argv.includes('--live')){
  for(const path of ['index.html','static/workspace.js','static/workspace.css','static/split-view.mjs','static/browser-pdf.mjs']){
    const response=await fetch('https://mgl-review.pages.dev/'+(path==='index.html'?'':path));
    assert.equal(response.status,200);
    const bytes=Buffer.from(await response.arrayBuffer());
    assert.ok(bytes.equals(readFileSync(resolve(root,path))),path+' differs from the published build');
    published.set(resolve(root,path),bytes);
  }
  console.log('PASS five published viewer responses match staging');
}

async function sample(colors,large=false){
  const pdf=await PDFDocument.create();
  for(const color of colors){
    const sheet=pdf.addPage([600,400]);
    sheet.drawRectangle({x:0,y:0,width:600,height:400,color:rgb(...color)});
  }
  if(large)pdf.context.register(pdf.context.stream(Buffer.alloc(26*1024**2)));
  return {name:'Drawing.pdf',mimeType:'application/pdf',buffer:Buffer.from(await pdf.save())};
}

const reservation=createServer().listen(0,'127.0.0.1');
await once(reservation,'listening');
const port=reservation.address().port;
await new Promise(done=>reservation.close(done));
const base='http://127.0.0.1:'+port;
const python=process.env.MGL_RENDER_PYTHON||'python';
const native=spawn(python,['cloud/native-render/server.py'],{cwd:repo,windowsHide:true,
  env:{...process.env,PYTHONPATH:repo,RENDER_HOST:'127.0.0.1',RENDER_PORT:String(port)},stdio:['ignore','inherit','inherit']});
const failures=[],prepared=[];
let mf,browser,db,bucket;
async function prepare(request){
  const revision=new URL(request.url).pathname.split('/').pop();
  try{
    const original=await bucket.get('revisions/'+revision+'/original.pdf');
    const source=Buffer.from(await original.arrayBuffer());
    const size=16*1024**2;
    for(let offset=0;offset<source.length;offset+=size){
      const sent=await fetch(base+'/source/'+revision+'?offset='+offset+'&total='+source.length,
        {method:'PUT',body:source.subarray(offset,offset+size)});
      assert.equal(sent.status,204);
    }
    await prepareDueRevision({DB:{withSession:()=>db},FILES:bucket},job=>
      fetch(base+'/prepare/'+revision,{method:'POST',body:JSON.stringify(job)}),revision);
    const state=await db.prepare('SELECT state FROM review_preview_jobs WHERE revision=?').bind(revision).first('state');
    assert.equal(state,'ready');
    prepared.push(revision);
    return new Response(null,{status:204});
  }catch(error){console.error(error);failures.push(error.message);return new Response(null,{status:500});}
}
try{
  for(let i=0;;i++){
    try{if((await fetch(base+'/health',{method:'HEAD'})).ok)break;}catch{}
    assert(i<60&&native.exitCode===null,'Native server did not start');
    await delay(100);
  }
  mf=new Miniflare({host:'127.0.0.1',https:true,modules:true,script:readFileSync(resolve(root,'_worker.js'),'utf8'),
    compatibilityDate:'2026-08-06',bindings:{ALLOW_LOCAL:'1'},d1Databases:['DB'],r2Buckets:['FILES'],
    serviceBindings:{NATIVE_RENDER:prepare,ASSETS:request=>{
      const path=new URL(request.url).pathname;
      const file=resolve(root,path==='/'||path.startsWith('/projects/')?'index.html':'.'+path);
      if(!file.startsWith(root+sep))return new Response(null,{status:404});
      try{return new Response(published.get(file)??readFileSync(file),{headers:{'Content-Type':types[extname(file)]||'application/octet-stream'}});}
      catch{return new Response(null,{status:404});}
    }}});
  const origin=(await mf.ready).origin;
  db=await mf.getD1Database('DB');
  bucket=await mf.getR2Bucket('FILES');
  const dir=resolve(repo,'cloud/migrations');
  const input=readdirSync(dir).filter(f=>f.endsWith('.sql')).sort().map(f=>readFileSync(resolve(dir,f),'utf8')).join('\n');
  const split=`import sqlite3,json,sys
q=''
parts=[]
for line in sys.stdin:
    q+=line
    if sqlite3.complete_statement(q):
        parts.append(q)
        q=''
print(json.dumps(parts))`;
  for(const sql of JSON.parse(execFileSync(python,['-c',split],{input,encoding:'utf8'})))await db.prepare(sql).run();
  const token=crypto.randomUUID().replaceAll('-','').repeat(2);
  await db.prepare("INSERT INTO accounts VALUES('owner','Owner','reviewer','fixture',9999999999)").run();
  await db.prepare("INSERT INTO accounts VALUES('peer','Peer','employee','test-peer',9999999999)").run();
  await db.prepare("INSERT INTO sessions VALUES(?,'owner',9999999999,0)").bind(await digest(token)).run();
  browser=await chromium.launch({channel:process.env.PLAYWRIGHT_BROWSER_CHANNEL||(process.platform==='win32'?'msedge':undefined)});
  const ctx=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width:1440,height:900}});
  await ctx.addCookies([{name:'__Host-mgl_review',value:token,url:origin,secure:true,httpOnly:true}]);
  const page=await ctx.newPage();
  page.setDefaultTimeout(20000);
  page.on('pageerror',error=>{console.error(error);failures.push(error.message);});
  page.on('response',r=>{if(r.status()>=400&&r.url().includes('/api/'))console.error(r.status(),r.url());});
  const get=async path=>(await ctx.request.get(origin+'/api/'+path)).json();
  const visible=async(number,pages,color)=>{
    await page.waitForFunction(n=>document.querySelector('#revisions').selectedOptions[0]?.text==='V'+n,number);
    await page.locator('#stage .prepared-sheet').first().waitFor();
    const revision=await page.inputValue('#revisions');
    assert.equal(await page.locator('#pageList button[data-page]').count(),pages);
    assert.equal(await page.getAttribute('#original','href'),'/api/revisions/'+revision+'/original');
    const image=page.locator('#stage .prepared-sheet').first();
    assert.ok((await image.getAttribute('src')).includes('/'+revision+'/prepared/1/'));
    assert.deepEqual(await image.evaluate(img=>{
      const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
      ctx.drawImage(img,0,0,1,1);
      return [...ctx.getImageData(0,0,1,1).data].slice(0,3);
    }),color);
    return revision;
  };
  const blue=await sample([[0,0,1]]),red=await sample([[1,0,0],[0,0,1]]),green=await sample([[0,1,0]],true);
  await page.goto(origin);
  await page.click('#catalogUpload');
  await page.setInputFiles('#batchFiles',blue);
  await page.click('#batchSubmit');
  await page.locator('#batchClose:text-is("Done")').waitFor();
  await page.click('#batchClose');
  assert.equal(await page.innerText('.pdf-version'),'V1');
  const [drawing]=await get('documents');
  assert.equal(drawing.pdf_version,1);
  const [first]=await get('documents/'+drawing.id+'/revisions');
  await page.locator('.catalog-link').click();
  assert.equal(await visible(1,1,[0,0,255]),first.id);
  const assignment=await ctx.request.post(origin+'/api/documents/'+drawing.id+'/issues',{
    headers:{'X-MGL-Review':'1'},data:{revision:first.id,page:1,assignee:'peer',instruction:'Check opening',
      priority:'normal',shape:{kind:'pin',points:[{x:.25,y:.25}]}}
  });
  assert.equal(assignment.status(),200,await assignment.text());
  const issue=(await assignment.json()).id;
  await page.click('#catalogBack');
  await page.setViewportSize({width:360,height:760});
  await page.locator('.catalog-replace').waitFor();
  assert.ok(await page.locator('#catalog').evaluate(el=>el.scrollWidth<=el.clientWidth));
  await page.click('.catalog-replace');
  assert.match(await page.innerText('#uploadDrawing'),/Drawing · V1 → V2/);
  await page.setInputFiles('#pdf',{...red,buffer:Buffer.from('Invalid PDF')});
  await page.click('#uploadSubmit');
  await page.locator('#uploadSubmit:enabled').waitFor();
  assert.equal((await get('documents'))[0].pdf_version,1);
  assert.ok(await page.isVisible('#uploadDialog'));
  await page.setInputFiles('#pdf',red);
  await page.click('#uploadSubmit');
  const second=await visible(2,2,[255,0,0]);
  assert.notEqual(second,first.id);
  assert.equal(new URL(page.url()).pathname,'/projects/'+drawing.id);
  await page.locator('#revisionCheck[open] [data-close]').click();
  console.log('PASS V1, invalid upload, catalog replacement V2 and two freshly prepared sheets');
  await page.setViewportSize({width:1440,height:900});
  await page.selectOption('#revisions',first.id);
  await visible(1,1,[0,0,255]);
  const deepLink=origin+'/projects/'+drawing.id+'?issue='+issue;
  await page.goto(deepLink);
  await page.locator('#detail').getByText('Check opening',{exact:true}).first().waitFor();
  await visible(1,1,[0,0,255]);
  await page.click('#upload');
  assert.match(await page.innerText('#uploadDrawing'),/Drawing · V2 → V3/);
  assert.ok(await page.isChecked('#asRevision'));
  await page.setInputFiles('#pdf',green);
  await page.click('#uploadSubmit');
  const third=await visible(3,1,[0,255,0]);
  assert.equal(new URL(page.url()).searchParams.has('issue'),false);
  assert.ok(green.buffer.length>25*1024**2);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM pdf_uploads WHERE revision_id=?').bind(third).first('n'),1);
  await page.reload();
  assert.equal(await visible(3,1,[0,255,0]),third);
  assert.deepEqual(await page.locator('#revisions option').allTextContents(),['V3','V2','V1']);
  assert.deepEqual((await get('documents')).map(r=>[r.id,r.pdf_version]),[[drawing.id,3]]);
  await page.goto(deepLink);
  assert.equal(await visible(1,1,[0,0,255]),first.id);
  assert.equal((await get('issues/'+issue)).revision_id,first.id);
  for(const [id,file] of [[first.id,blue],[second,red],[third,green]]){
    const original=await ctx.request.get(origin+'/api/revisions/'+id+'/original');
    assert.ok((await original.body()).equals(file.buffer));
  }
  assert.deepEqual(prepared,[first.id,second,third]);
  assert.deepEqual(failures,[]);
  console.log('PASS V3 multipart from V1, latest after reload, independent images and byte-identical originals');
}finally{
  await browser?.close();
  await mf?.dispose();
  native.kill();
}
