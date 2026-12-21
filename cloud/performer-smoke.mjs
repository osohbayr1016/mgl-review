// Edge + real PDF.js. All accounts, drawings and writes stay in the local fixture.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {chromium} from 'playwright';
import {doc,revision,fixture} from './layer-fixture.mjs';
import {pickAssignee} from './assignee-picker-test.mjs';

const dist=pathToFileURL(resolve(process.argv[2]||'dist')+'/');
const live=process.argv.includes('--live'),origin='https://mgl-review.pages.dev';
const {default:worker}=await import(new URL('_worker.js',dist));
const bytes=execFileSync(process.env.MGL_RENDER_PYTHON||'python',[
  fileURLToPath(new URL('../tests/performer_pdf.py',import.meta.url))],{windowsHide:true});
const {request,sqlite,hits}=await fixture(worker,bytes);
sqlite.exec(`
  UPDATE accounts SET name='Бат Өсөхбаяр' WHERE id='peer';
  INSERT INTO accounts VALUES ('second','Амар Үйлст','employee','second',9999999999),
   ('one','Ням Бат','employee','one',9999999999),('two','Наран Бат','employee','two',9999999999),
   ('outside','Цэнд Дөлгөөн','employee','outside',9999999999);
  INSERT INTO members VALUES('${doc}','second'),('${doc}','one'),('${doc}','two');
  UPDATE revisions SET pages=5;
  UPDATE review_prepared_pages SET width=1000,height=700;
`);
for(let n=2;n<=5;n++)sqlite.prepare('INSERT INTO review_prepared_pages(revision,page,width,height,scale) VALUES(?,?,1000,700,1)').run(revision,n);
const browser=await chromium.launch({channel:process.env.PLAYWRIGHT_BROWSER_CHANNEL||'msedge'});
const tab=await browser.newPage({viewport:{width:1440,height:900},serviceWorkers:'block'});
const errors=[],writes=[];
tab.setDefaultTimeout(10000);
tab.on('pageerror',e=>errors.push(e.message));
let release;
const original=new Promise(resolve=>{release=resolve;});
await tab.routeWebSocket('**/*',ws=>ws.close());
await tab.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url()),p=url.pathname;
  if(url.origin!==origin)return route.abort();
  if(p.startsWith('/api/')){
    if(p.endsWith('/original'))await original;
    if(req.method()!=='GET')writes.push(p);
    const response=await request(p.slice(5)+url.search,'owner',req.method(),req.postDataJSON(),req.headers().range);
    return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:Buffer.from(await response.arrayBuffer())});
  }
  if(req.method()!=='GET')return route.abort();
  if(live)return route.continue();
  const file=new URL(p.startsWith('/projects/')?'index.html':p.slice(1),dist);
  if(!file.href.startsWith(dist.href))return route.abort();
  const body=await readFile(file).catch(()=>null);
  const contentType=p.endsWith('.css')?'text/css':p.endsWith('.js')||p.endsWith('.mjs')?'text/javascript':'text/html';
  return body?route.fulfill({body,contentType}):route.fulfill({status:404});
});
const value=tab.locator('#assigneeValue');
const selected=label=>tab.locator('#assigneeValue',{hasText:label}).waitFor();
const open=async n=>{
  await tab.click('#pageList [data-page="'+n+'"]');
  await tab.locator('#stage[data-sheet="'+n+'"] .prepared-sheet').waitFor();
};
const place=async x=>{
  if(await tab.getAttribute('#addPin','aria-pressed')!=='true')await tab.click('#addPin');
  const b=await tab.locator('#overlay').boundingBox();
  await tab.locator('#overlay').click({position:{x:x*b.width,y:.34*b.height}});
  await tab.locator('#instruction').waitFor();
};
const readLabel=n=>tab.evaluate(async ([id,n])=>
  (await import('/static/browser-pdf.mjs')).revitLabel(id,n,AbortSignal.timeout(8000)),[revision,n]);
try{
  await tab.goto(origin+'/projects/'+doc);
  await tab.locator('#stage .prepared-sheet').waitFor();
  assert.equal(hits.range,0);
  await tab.selectOption('#markupMode','separate');
  await place(.23);
  await pickAssignee(tab,'second');
  release();
  assert.equal((await readLabel(1)).performer,'Б.Өсөхбаяр');
  assert.equal(await value.textContent(),'Үйлст А.');
  await place(.42);
  await selected('Өсөхбаяр Б.');
  assert.match(await tab.textContent('#assigneeHelp'),/Гүйцэтгэсэн/);
  assert.equal(await tab.innerText('#assignSubmit'),'Assign correction');
  await pickAssignee(tab,'');
  await tab.click('#previousDraft');
  await selected('Үйлст А.');
  await tab.click('#nextDraft');
  assert.equal(await tab.innerText('#assignSubmit'),'Save markup');
  await tab.keyboard.press('0');
  await place(.68);
  await selected('Өсөхбаяр Б.');
  assert.deepEqual(writes,[]);
  await tab.fill('#instruction','Check the door');
  await tab.click('#assignSubmit');
  await tab.locator('#draftPosition',{hasText:'2 / 2'}).waitFor();
  assert.deepEqual(writes,['/api/documents/'+doc+'/issues']);
  const issue=sqlite.prepare("SELECT assignee,page FROM issues WHERE instruction='Check the door'").get();
  assert.equal(issue.assignee,'peer');
  assert.equal(issue.page,1);
  console.log('PASS delayed PDF read, manual override, clear, independent defaults and confirmed recipient');
  await open(2);
  await place(.4);
  await selected('Үйлст А.');
  await pickAssignee(tab,'peer');
  await tab.reload();
  await tab.locator('#stage .prepared-sheet').waitFor();
  await open(2);
  await selected('Өсөхбаяр Б.');
  await open(1);
  assert.equal(await tab.innerText('#assignSubmit'),'Save markup');
  for(const n of [3,4,5]){
    await open(n);
    await place(.35);
    const label=await readLabel(n);
    assert.equal(label.performer,({4:'Н.Бат',5:'Ц.Дөлгөөн'})[n]);
    assert.equal(await value.textContent(),'Select a person (optional)');
    assert.equal(await tab.innerText('#assignSubmit'),'Save markup');
  }
  assert.equal(writes.length,1);
  assert.deepEqual(errors,[]);
  console.log('PASS page-specific names, manual choices after reload, blank row, duplicate and ineligible names',hits);
  await tab.click('#chatReviewButton');
  await tab.click('#chatResults');
  const finding={cell:'B3',issue:'Check clearance',evidence:'D1',fix:'Compare the plan',assignee:'outside'};
  await tab.fill('#chatReply',JSON.stringify({review:'F00DBAAD',findings:[
    {...finding,sheet:1},{...finding,sheet:1,cell:'C4'},{...finding,sheet:2}]}));
  await tab.click('#chatParse');
  await tab.getByRole('button',{name:'Use this drawing revision'}).click();
  const card=n=>tab.locator('#chatFindings article[data-finding="'+n+'"]');
  const choice=(n,label)=>card(n).locator('.assignee-value',{hasText:label}).waitFor();
  await choice(1,'Өсөхбаяр Б.');
  await choice(2,'Өсөхбаяр Б.');
  await card(1).locator('.assignee-trigger').click();
  await card(1).getByRole('option',{name:'No assignee'}).click();
  await card(3).locator('.finding-jump').click();
  await choice(3,'Үйлст А.');
  await card(1).locator('.finding-jump').click();
  await choice(1,'Add people');
  await card(1).locator('.finding-edit').click();
  await tab.locator('#instruction').waitFor();
  assert.equal(await tab.innerText('#assignSubmit'),'Save markup');
  assert.equal(writes.length,1);
  assert.deepEqual(errors,[]);
  console.log('PASS multiple imported drafts, ignored reply assignee, per-sheet choices and explicit clear before editing');
}finally{release();await browser.close();sqlite.close();}
