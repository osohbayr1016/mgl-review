// Edge uses local Workers and D1 for every API request, even with --live.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve, sep, extname } from 'node:path';
import { chromium } from 'playwright';
import { PDFDocument } from 'pdf-lib';
import { digest } from './http.mjs';

const miniflare=createRequire(import.meta.url)(process.env.MINIFLARE_PATH || 'miniflare');
const {Miniflare}=miniflare;
// Miniflare 5 converts the earlier single-Worker options with its own helper.
const v4Options=options=>miniflare.convertV4MiniflareOptions?.(options)??options;
const root = resolve(process.argv[2] || 'dist'), live = process.argv.includes('--live');
const origin = 'https://mgl-review.pages.dev';
const mf = new Miniflare(v4Options({host:'127.0.0.1',modules:true,script:readFileSync(resolve(root,'_worker.js'),'utf8'),
  compatibilityDate:'2026-08-06',bindings:{PRODUCTION_HOST:new URL(origin).hostname},
  d1Databases:['DB'],r2Buckets:['FILES']}));
const errors = [], moves = [], folder = 'f'.repeat(32);
let browser;
try {
  const db = await mf.getD1Database('DB');
  const sql = readdirSync('migrations').filter(f=>f.endsWith('.sql')).sort()
    .map(f=>readFileSync('migrations/'+f,'utf8')).join('\n');
  const split = `import sqlite3,json,sys
parts=[]
statement=''
for line in sys.stdin:
    statement+=line
    if sqlite3.complete_statement(statement):
        parts.append(statement)
        statement=''
print(json.dumps(parts))`;
  for(const statement of JSON.parse(execFileSync('python',['-c',split],{input:sql,encoding:'utf8'}))){
    await db.prepare(statement).run();
  }
  const sessions = {};
  for(const id of ['creator','organizer','observer']){
    const token = crypto.randomUUID().replaceAll('-','').repeat(2);
    sessions[id] = '__Host-mgl_review='+token;
    await db.prepare('INSERT INTO accounts VALUES(?,?,?,?,9999999999)').bind(id,id,id==='observer'?'employee':'reviewer',id).run();
    await db.prepare('INSERT INTO sessions VALUES(?,?,9999999999,0)').bind(await digest(token),id).run();
  }
  await db.prepare("INSERT INTO review_folders VALUES(?,'Plans','organizer',NULL,'today')").bind(folder).run();
  for(let i=1;i<=17;i++){
    const id = String(i).padStart(32,'0');
    await db.batch([
      db.prepare("INSERT INTO documents VALUES(?,?,'creator')").bind(id,'Sheet '+String(i).padStart(2,'0')),
      db.prepare('INSERT INTO members SELECT ?,id FROM accounts').bind(id),
      db.prepare("INSERT INTO assets VALUES(?,'creator',50,1,'today')").bind(id),
      db.prepare("INSERT INTO revisions VALUES(?,?,'creator',?,'hash',4,'today')").bind(id,id,id)
    ]);
  }
  browser = await chromium.launch({channel:process.env.PLAYWRIGHT_BROWSER_CHANNEL||'msedge'});
  async function open(actor,width=1280){
    const page = await browser.newPage({viewport:{width,height:900},serviceWorkers:'block'});
    page.setDefaultTimeout(10000);
    page.on('pageerror',e=>{console.error(e);errors.push(e.message);});
    await page.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url());
      if(url.origin!==origin)return route.abort();
      if(url.pathname.startsWith('/api/')){
        const headers={Cookie:sessions[actor],Origin:origin};
        for(const name of ['content-type','x-mgl-review','x-mgl-pdf-pages'])if(req.headers()[name])headers[name]=req.headers()[name];
        const payload=req.postDataBuffer();
        if(payload)headers['Content-Length']=String(payload.length);
        const response=await mf.dispatchFetch(url.href,{method:req.method(),headers,body:payload});
        const body=Buffer.from(await response.arrayBuffer());
        if(url.pathname==='/api/documents/move')moves.push(response.status);
        if(!response.ok)console.log(url.pathname,response.status,body.toString().slice(0,150));
        return route.fulfill({status:response.status,contentType:'application/json',body});
      }
      if(req.method()!=='GET')return route.abort();
      if(live)return route.continue();
      const file=resolve(root,url.pathname.startsWith('/static/')?'.'+url.pathname:'index.html');
      if(!file.startsWith(root+sep))return route.abort();
      const types={'.mjs':'text/javascript','.js':'text/javascript','.html':'text/html','.css':'text/css','.svg':'image/svg+xml'};
      return route.fulfill({body:readFileSync(file),contentType:types[extname(file)]||'application/octet-stream'});
    });
    await page.goto(origin);
    await page.locator('#catalogList a').first().waitFor();
    return page;
  }
  const p=await open('organizer'), target=p.locator('#catalogList a[href^="/folders/"]');
  const sheet=p.getByRole('link',{name:/Sheet 01/});
  // Rename, Delete and Move live in the row menu.
  const choose=async(page,title,action)=>{
    await page.getByRole('button',{name:'Actions for '+title,exact:true}).click();
    await page.getByRole('menuitem',{name:action}).click();
  };
  const refused=async(page,title,action,reason)=>{
    await page.getByRole('button',{name:'Actions for '+title,exact:true}).click();
    const entry=page.getByRole('menuitem',{name:action});
    assert.equal(await entry.getAttribute('aria-disabled'),'true');
    assert.match(await entry.textContent(),reason);
    await page.keyboard.press('Escape');
  };
  const moveTo=async title=>{
    await p.locator('#catalogMoveSubmit').click();
    await p.locator('#moveChoices label').filter({hasText:title}).click();
    await p.locator('#moveSubmit').click();
  };
  await refused(p,'Sheet 01','Delete',/Only the PDF creator/);
  const folderRow=p.locator('#catalogList > [data-kind="folder"]');
  const rename={click:async()=>{
    await folderRow.first().click({button:'right'});
    await p.getByRole('menuitem',{name:'Rename'}).click();
  }}, name=p.locator('#folderName'), save=p.locator('#folderSubmit');
  await rename.click();
  assert.equal(await name.inputValue(),'Plans');
  assert.equal(await p.locator('#folderProjectLabel').isVisible(),false);
  assert.equal(await name.evaluate(el=>el.selectionEnd-el.selectionStart),5);
  await name.fill('Cancel this');
  await p.locator('#folderDialog [data-close]').click();
  await p.getByLabel('Select Sheet 01').check();
  await rename.click();
  assert.equal(await name.inputValue(),'Plans');
  await name.fill('  ');
  await save.click();
  await p.getByText('Enter a folder name.').waitFor();
  await name.fill('  Архитектур  ');
  await name.press('Enter');
  await target.filter({hasText:'Архитектур'}).waitFor();
  assert.equal(await p.getByLabel('Select Sheet 01').isChecked(),true);
  await p.locator('#catalogMoveSubmit').click();
  assert.equal(await p.locator('#moveChoices label').last().textContent(),'Архитектур');
  await p.locator('#moveDialog [data-close]').click();
  await p.getByLabel('Select Sheet 01').uncheck();
  await p.locator('#catalogSearch').fill('архитектур');
  assert.equal(await target.count(),1);
  await p.locator('#catalogSearch').fill('');
  assert.equal(await target.getAttribute('href'),'/folders/'+folder);
  console.log('PASS folder rename, cancel, whitespace validation, keyboard save, selection, search and stable link');
  await sheet.dragTo(target);
  await target.filter({hasText:'1 PDF'}).waitFor();
  assert.equal(await sheet.count(),0);
  assert.equal(await p.locator('#batchDialog[open]').count(),0);
  await p.reload();
  await p.locator('#catalogSelectAll').check();
  await p.getByRole('link',{name:/Sheet 02/}).dragTo(target);
  await target.filter({hasText:'17 PDFs'}).waitFor();
  await target.click();
  await sheet.waitFor();
  await refused(p,'Sheet 02','Delete',/Only the PDF creator/);
  await refused(p,'Sheet 02','Rename',/Only creator/);
  console.log('PASS real drag, persistence, multi-select, 17 shared PDFs, inactive non-creator trash');
  await p.setViewportSize({width:390,height:844});
  await p.getByLabel('Select Sheet 01').check();
  assert(await p.locator('#catalog').evaluate(el=>el.scrollWidth<=el.clientWidth));
  await moveTo('Main list');
  await sheet.waitFor({state:'detached'});
  await p.locator('#renameFolder').click();
  assert.equal(await name.inputValue(),'Архитектур');
  await name.fill('Бүтээц');
  await save.click();
  await p.locator('#catalogTitle').filter({hasText:'Бүтээц'}).waitFor();
  assert.equal(await p.title(),'Бүтээц · MGL Review Studio');
  assert.equal(new URL(p.url()).pathname,'/folders/'+folder);
  await p.locator('#folderHome').click();
  await sheet.waitFor();
  await target.filter({hasText:'Бүтээц'}).waitFor();
  assert(await p.locator('#catalog').evaluate(el=>el.scrollWidth<=el.clientWidth));
  await p.locator('#catalogSelectAll').check();
  await moveTo('Бүтээц');
  await target.filter({hasText:'17 PDFs'}).waitFor();
  assert.deepEqual(moves,[200,200,200,200]);
  const observer=await open('observer');
  await observer.getByRole('link',{name:/Бүтээц/}).waitFor();
  await observer.locator('.catalog-more').first().click();
  assert.deepEqual(await observer.getByRole('menuitem').allTextContents(),['Open','Open in new tab','Share','Details']);
  await observer.keyboard.press('Escape');
  await observer.locator('#catalogList a').first().click();
  await observer.getByRole('link',{name:/Sheet 01/}).waitFor();
  assert.equal(await observer.locator('#renameFolder').isVisible(),false);
  assert.equal(await observer.locator('.catalog-check').count(),0);
  const creator=await open('creator');
  await refused(creator,'Бүтээц','Rename',/Only organizer/);
  await creator.locator('#catalogList a').first().click();
  assert.equal(await creator.locator('#renameFolder').isVisible(),false);
  await creator.getByRole('link',{name:/Sheet 01/}).waitFor();
  await choose(creator,'Sheet 01','Rename');
  await creator.locator('#folderName').fill('Лист 01.pdf');
  await creator.locator('#folderSubmit').click();
  await creator.getByRole('link',{name:/Лист 01/}).waitFor();
  await choose(creator,'Лист 01','Delete');
  await creator.locator('#catalogDeleteDialog button[data-close]').click();
  await choose(creator,'Лист 01','Delete');
  await creator.locator('#catalogDeleteSubmit').click();
  await creator.getByRole('link',{name:/Лист 01/}).waitFor({state:'detached'});
  await p.reload();
  await target.filter({hasText:'16 PDFs'}).waitFor();
  assert.equal(await db.prepare('SELECT COUNT(*) FROM revisions').first('COUNT(*)'),17);
  assert.equal(await db.prepare('SELECT actor FROM deleted_documents').first('actor'),'creator');
  console.log('PASS 390px Move control, return to main list, observer, creator cancel and delete, original revisions retained');
  await rename.click();
  await p.locator('#folderDialog[open]').waitFor();
  await p.keyboard.press('Escape');
  await p.locator('#newFolder').click();
  assert.equal(await name.inputValue(),'');
  await name.fill('New plans');
  await save.click();
  await p.locator('#batchDialog[open]').waitFor();
  const pdf=await PDFDocument.create();
  pdf.addPage([400,300]);
  await p.locator('#batchFiles').setInputFiles({name:'New sheet.pdf',mimeType:'application/pdf',buffer:Buffer.from(await pdf.save())});
  await p.locator('#batchSubmit').click();
  await p.getByRole('button',{name:'Done',exact:true}).click();
  await p.locator('#renameFolder').click();
  assert.equal(await name.inputValue(),'New plans');
  await name.fill('Final plans');
  await save.click();
  await p.locator('#catalogTitle').filter({hasText:'Final plans'}).waitFor();
  await p.reload();
  await p.locator('#catalogTitle').filter({hasText:'Final plans'}).waitFor();
  await p.getByRole('link',{name:/New sheet/}).waitFor();
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM folder_renames').first('n'),3);
  assert.deepEqual(errors,[]);
  console.log('PASS rename after move and upload, owner-only controls, shared name, new folder dialog and reload');
} finally {
  await browser?.close();
  await mf.dispose();
}
