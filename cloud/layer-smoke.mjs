import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { PDFDocument, PDFName } from 'pdf-lib';
import { fixture, doc, issue } from './layer-fixture.mjs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = process.env.MGL_PAGES_DIST ? pathToFileURL(resolve(process.env.MGL_PAGES_DIST) + '/') : new URL('./dist/',import.meta.url);
const {default:worker} = await import(new URL('_worker.js',dist));

const live = process.argv.includes('--live');
const {request,sqlite,hits} = await fixture(worker);
const browser = await chromium.launch({channel:'msedge'});
const origin = 'https://mgl-review.pages.dev';
const errors = [];
async function open(actor,width=1440) {
  const ctx = await browser.newContext({viewport:{width,height:920},serviceWorkers:'block'});
  await ctx.route('**/*',async route => {
    const req = route.request(), {origin:site,pathname,search} = new URL(req.url());
    if (site !== origin) return route.abort();
    if (pathname.startsWith('/api/')) {
      const response = await request(pathname.slice(5)+search,actor,req.method(),
        req.postData() ? req.postDataJSON() : undefined,req.headers().range);
      const body = Buffer.from(await response.arrayBuffer());
      if (response.status >= 400) console.error(pathname,response.status,body.toString().slice(0,150));
      return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body});
    }
    if (req.method() !== 'GET') return route.abort();
    if (live) return route.continue();
    const path = pathname.startsWith('/projects/') ? '/index.html' : pathname;
    const type = path.endsWith('.html') ? 'text/html' : path.endsWith('.css') ? 'text/css' : 'text/javascript';
    try { await route.fulfill({body:await readFile(new URL(path.slice(1),dist)),contentType:type}); }
    catch { await route.fulfill({status:404}); }
  });
  const page = await ctx.newPage();
  page.on('pageerror', e => {console.error(e);errors.push(e.message);});
  page.on('console',m => { if (m.type()==='error') console.error(m.text().slice(0,200)); });
  page.setDefaultTimeout(8000);
  await page.goto(origin+'/projects/'+doc);
  await page.locator('#stage .prepared-sheet').waitFor();
  return page;
}
const button = (p,name) => p.getByRole('button',{name,exact:true});
async function named(p,control,value) {
  p.once('dialog',d => d.accept(value));
  await button(p,control).click();
  await p.locator('#layerBody:not([inert])').waitFor();
}
let p;
try {
  p = await open('owner');
  const number=p.locator('#overlay [data-issue="'+issue+'"] .correction-number');
  assert.equal(await number.textContent(),'01');
  assert.equal(await p.locator('#issueList .correction-ref').textContent(),'01');
  await p.waitForFunction(()=>{
    const rect=document.querySelector('#overlay .correction-number rect');
    return rect&&Math.abs(rect.getBoundingClientRect().height-22)<1;
  });
  assert.deepEqual(hits,{full:0,range:0,fit:1});
  await button(p,'Layers').click();
  await button(p,'Walls').waitFor();
  await button(p,'Show Doors').click();
  async function pixel(x,y,r,g,b) {
    await p.waitForFunction(([x,y,r,g,b]) => {
      for (const c of document.querySelectorAll('#tiles canvas[data-painted]')) {
        const px = (x-parseFloat(c.style.left))*c.width/parseFloat(c.style.width);
        const py = (y-parseFloat(c.style.top))*c.height/parseFloat(c.style.height);
        if (px<0 || py<0 || px>=c.width || py>=c.height) continue;
        const a = c.getContext('2d').getImageData(px,py,1,1).data;
        if ([r,g,b].every((v,i)=>Math.abs(a[i]-v)<6)) return true;
      }
      return false;
    },[x,y,r,g,b]);
  }
  await pixel(120,460,0,0,255);
  await pixel(120,100,255,0,0);
  await button(p,'Isolate Doors').click();
  await pixel(120,100,255,255,255);
  await button(p,'Doors').click();
  await p.getByLabel('Color override').fill('#00ff00');
  await pixel(120,460,0,255,0);
  const opacity = value => p.getByLabel('Opacity').evaluate((e,v) => {
    e.value = v; e.dispatchEvent(new Event('change',{bubbles:true}));
  },value);
  await opacity(50);
  await pixel(120,460,127,255,127);
  await p.getByLabel('Saved views').selectOption('reset');
  assert.equal(await p.locator('#tiles canvas').count(),0);
  // Rendering layers reads the PDF and starts its one-time local copy.
  assert.equal(hits.range,1);
  assert.equal(hits.fit,1);
  assert(hits.full<=1);
  console.log('PASS rotated OCG color, alpha, hide, isolate, original fit retained',hits);

  await button(p,'Markups').click();
  await named(p,'New group','MEP');
  await named(p,'New group','Level 2');
  await named(p,'New layer','Notes');
  await named(p,'Rename layer','Review notes');
  const notes = await p.locator('.layer-row').filter({hasText:'Review notes'}).getAttribute('data-layer');
  const baseRow = p.locator('.layer-row[data-layer="base"]');
  const groupRow = p.locator('.layer-row').filter({hasText:'MEP'});
  await baseRow.dragTo(groupRow,{targetPosition:{x:20,y:2}});
  await p.waitForFunction(()=>document.querySelector('.layer-row').dataset.layer==='base');
  await button(p,'Move down').click();
  await p.waitForFunction(()=>document.querySelector('.layer-row').dataset.layer!=='base');
  await button(p,'Review notes').click();
  await button(p,'Text').click();
  await p.locator('#overlay').click({position:{x:90,y:160}});
  await p.locator('[data-draft][data-layer="'+notes+'"]').waitFor();
  await p.locator('#taskOptions').click();
  await p.locator('#cancelDraft').click();
  console.log('PASS drag ordering, keyboard equivalent and draft on selected layer');
  await button(p,'Markups').click();
  await button(p,'Select all objects (1)').click();
  await p.getByLabel('Move selected objects to').selectOption(notes);
  await p.locator('[data-issue="'+issue+'"][data-layer="'+notes+'"]').waitFor();
  await button(p,'Lock MEP').click();
  await button(p,'Unlock MEP').waitFor();
  assert(await button(p,'Rename layer').isDisabled());
  await button(p,'Unlock MEP').click();
  await button(p,'Lock MEP').waitFor();
  await p.getByLabel('Color override').fill('#ff00ff');
  await p.locator('[data-issue][stroke="#ff00ff"]').waitFor();
  await opacity(60);
  await p.locator('[data-issue][opacity="0.6"]').waitFor();
  await button(p,'Hide MEP').click();
  assert.equal(await p.locator('[data-issue]').count(),0);
  await named(p,'Save view','Personal');
  await p.getByLabel('Save view for').selectOption('shared');
  // A fresh panel render must not undo the user's sharing choice before Save.
  await button(p,'Collapse MEP').click();
  assert.equal(await p.getByLabel('Save view for').inputValue(),'shared');
  await button(p,'Expand MEP').click();
  await named(p,'Save view','Coordination');
  assert.equal(await p.getByLabel('Save view for').inputValue(),'personal');
  await button(p,'Show MEP').click();
  const peer = await open('peer',390);
  await button(peer,'Layers').click();
  await button(peer,'Walls').waitFor();
  await peer.getByLabel('Saved views').selectOption('s0');
  assert.equal(await peer.locator('[data-issue]').count(),0);
  assert.equal(await peer.locator('option[value=p0]').count(),0);
  assert.equal(await button(peer,'New layer').count(),0);
  assert(await peer.evaluate(()=>document.documentElement.scrollWidth<=390));
  await peer.context().close();
  console.log('PASS nested groups, rename, move, lock, appearance, personal/shared views, mobile employee');
  await p.reload();
  await p.locator('[data-issue][opacity="0.6"]').waitFor();
  await button(p,'Dark Drawing Mode').click();
  assert.equal(await button(p,'Dark Drawing Mode').getAttribute('aria-pressed'),'true');
  await button(p,'Layers').click();
  await button(p,'Walls').waitFor();
  await p.getByLabel('Saved views').selectOption('p0');
  assert.equal(await p.locator('[data-issue]').count(),0);
  await p.getByLabel('Saved views').selectOption('reset');
  await button(p,'Review notes').click();
  const print = async expected => {
    await p.evaluate(() => {
      window.print = () => {
        const c = document.createElement('canvas'), ctx = c.getContext('2d');
        c.width = 600; c.height = 800;
        ctx.drawImage(document.querySelector('.layer-print img'),0,0,600,800);
        window.sample = [...ctx.getImageData(360,440,1,1).data].slice(0,3);
      };
      window.sample = null;
    });
    await p.locator('#layerOutput button').first().click();
    await p.waitForFunction(()=>window.sample);
    const pixel = await p.evaluate(()=>window.sample);
    assert.deepEqual(pixel,expected);
  };
  await print([255,102,255]);
  await p.getByRole('checkbox',{name:'Print',exact:true}).uncheck();
  await print([255,255,255]);
  const exportPDF = async () => {
    const downloaded = p.waitForEvent('download');
    p.once('dialog',d=>d.accept());
    await button(p,'Export PDF').click();
    const bytes = await readFile(await (await downloaded).path());
    const copy = await PDFDocument.load(bytes);
    const props = copy.catalog.lookup(PDFName.of('OCProperties'));
    const groups = props.lookup(PDFName.of('OCGs')).asArray().map(ref => copy.context.lookup(ref).lookup(PDFName.of('Name')).decodeText());
    return {bytes,groups};
  };
  const first = await exportPDF();
  assert.deepEqual(first.groups,['Walls','Doors','Review notes','Markups']);
  const sample = await p.evaluate(async data => {
    const pdf = await import('/static/'+(await (await fetch('/static/browser-pdf.mjs')).text()).match(/pdfjs\/[a-f0-9]+\/pdf.min.mjs/)[0]);
    pdf.GlobalWorkerOptions.workerSrc = (await (await fetch('/static/browser-pdf.mjs')).text()).match(/pdfjs\/[a-f0-9]+\/pdf.min.mjs/)[0].replace('pdf.min','pdf.worker.min').replace('pdfjs/','/static/pdfjs/');
    const task = pdf.getDocument({data:Uint8Array.from(data)});
    const file = await task.promise;
    const sheet = await file.getPage(1);
    const viewport = sheet.getViewport({scale:1});
    const canvas = document.createElement('canvas');
    canvas.width = viewport.width; canvas.height = viewport.height;
    const config = await file.getOptionalContentConfig(), pixels=[];
    for (const visible of [true,false]) {
      const [ref] = [...config].find(([,v]) => v.name === 'Review notes');
      config.setVisibility(ref,visible);
      await sheet.render({canvas,viewport,optionalContentConfigPromise:Promise.resolve(config)}).promise;
      pixels.push([...canvas.getContext('2d').getImageData(360,440,1,1).data]);
    }
    await task.destroy();
    return pixels;
  },[...first.bytes]);
  assert.deepEqual(sample,[[255,102,255,255],[255,255,255,255]]);
  await p.getByRole('checkbox',{name:'Export',exact:true}).uncheck();
  assert.deepEqual((await exportPDF()).groups,['Walls','Doors','Markups']);
  await button(p,'Walls').click();
  await p.getByLabel('Color override').fill('#ff00ff');
  assert.deepEqual((await exportPDF()).groups,['Markups']);
  await button(p,'Review notes').click();
  console.log('PASS print pixels and export with dark drawing enabled, reopened PDF layer toggle at original crop, rotation and UserUnit');
  await named(p,'Delete layer','');
  await p.locator('[data-issue][data-layer=base]').waitFor();
  assert.equal(sqlite.prepare('SELECT state FROM review_preview_jobs').get().state,'ready');
  assert.deepEqual(errors,[]);
  console.log('PASS safe deletion and no preparation jobs',hits);
  const {checkMemberMarkup}=await import('./check-member-markup.mjs');
  await checkMemberMarkup(await open('peer',390),await open('owner'));
  assert.deepEqual(errors,[]);
} catch (e) {
  if (p) {
    console.log(await p.locator('#layerPanel').innerText({timeout:1000}).catch(()=>''),await p.locator('#toast').textContent({timeout:1000}).catch(()=>''));
    await p.screenshot({path:'.wrangler/layer-smoke-error.png'}).catch(()=>{});
  }
  throw e;
} finally {await browser.close();sqlite.close();}
