// Uses the packaged worker with a synthetic database in both modes. --live reads public assets only.
import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { fixture, doc, revision } from './layer-fixture.mjs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const dist=process.argv[2]&&!process.argv[2].startsWith('--')?pathToFileURL(resolve(process.argv[2])+'/'):new URL('./dist/',import.meta.url);
const {default:worker}=await import(new URL('_worker.js',dist));

const {request,sqlite}=await fixture(worker);
sqlite.exec(`UPDATE revisions SET pages=2 WHERE id='${revision}';
  INSERT INTO review_prepared_pages(revision,page,width,height,scale) VALUES('${revision}',2,600,800,1);
  UPDATE accounts SET name='Б. Сараа' WHERE id='peer';
  UPDATE accounts SET name='Д. Бат' WHERE id='owner';`);
const origin='https://mgl-review.pages.dev', live=process.argv.includes('--live');
const browser=await chromium.launch({channel:'msedge'});
const errors=[];
async function open(actor,width) {
  const context=await browser.newContext({viewport:{width,height:900},serviceWorkers:'block'});
  await context.route('**/*',async route=>{
    const req=route.request(), url=new URL(req.url());
    if (url.origin!==origin) return route.abort();
    if (url.pathname.startsWith('/api/')) {
      const res=await request(url.pathname.slice(5)+url.search,actor,req.method(),
        req.postData()?req.postDataJSON():undefined,req.headers().range);
      if (res.status>=400) errors.push([url.pathname,res.status]);
      return route.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body:Buffer.from(await res.arrayBuffer())});
    }
    if (req.method()!=='GET') return route.abort();
    if (live) return route.continue();
    const file=url.pathname.startsWith('/static/')?url.pathname:'/index.html';
    const contentType=file.endsWith('.html')?'text/html':file.endsWith('.css')?'text/css':
      file.endsWith('.svg')?'image/svg+xml':file.endsWith('.json')?'application/json':'text/javascript';
    return route.fulfill({body:await readFile(new URL(file.slice(1),dist)),contentType});
  });
  const page=await context.newPage();
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(11000);
  await page.goto(origin+'/projects/'+doc);
  await page.locator('#stage .prepared-sheet').waitFor();
  return page;
}
const shot=async (p,name)=>{
  if (process.env.MGL_REVIEW_SHOTS) await p.screenshot({path:process.env.MGL_REVIEW_SHOTS+'/'+name+'.png'});
};
const state=(p,n,status)=>p.locator('[data-sheet="'+n+'"][data-review="'+status+'"]').waitFor({state:'attached'});
const browsing=async p=>{
  assert.equal(await p.locator('#sheetReview').getAttribute('aria-expanded'),'false');
  assert.equal(await p.locator('#sheetReviewBar').isVisible(),false);
  assert.equal(await p.locator('.sheet-stage').evaluateAll(nodes=>nodes.every(
    el=>getComputedStyle(el).outlineStyle==='none')),true,'Review border visible while browsing');
  assert.equal(await p.locator('#sheetReview[data-review], #pageList [data-review], #pageList [data-review-label], #pageList [aria-description]').count(),0);
  assert.equal(await p.locator('#viewport').getAttribute('data-cursor'),'grab');
};
const fit=async page=>assert.deepEqual(await page.evaluate(()=>['html','.app-header','#sheetReviewBar','#reviewersDialog']
  .filter(sel=>{const el=document.querySelector(sel);return el.scrollWidth>el.clientWidth+1;})),[]);
let peer,owner;
try {
  peer=await open('peer',1440);
  owner=await open('owner',390);
  await browsing(peer);
  await peer.selectOption('#markupMode','separate');
  await peer.click('#sheetReview');
  await peer.getByRole('button',{name:'Start review',exact:true}).waitFor();
  await peer.click('#sheetReview');
  await browsing(peer);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM sheet_reviews').get().n,0);
  await peer.click('#sheetReview');
  await peer.click('#reviewStart');
  await state(peer,1,'reviewing');
  assert.equal(await peer.locator('#stage').evaluate(el=>getComputedStyle(el).outlineColor),'rgb(234, 179, 8)');
  await peer.fill('#reviewNote','Хэмжээсийг шалгана уу');
  await peer.locator('#reviewDecision').getByRole('button',{name:'Давхардсан байна'}).click();
  assert.equal(await peer.inputValue('#reviewNote'),'Хэмжээсийг шалгана уу Давхардсан байна');
  await peer.click('#reviewPin');
  await peer.click('#sheetReview');
  await browsing(peer);
  await peer.click('#sheetReview');
  await state(peer,1,'reviewing');
  assert.equal(await peer.inputValue('#reviewNote'),'Хэмжээсийг шалгана уу Давхардсан байна');
  await owner.click('#sheetReview');
  await state(owner,1,'reviewing');
  await peer.click('#reviewPin');
  const box=await peer.locator('#overlay').boundingBox();
  await peer.mouse.click(box.x+box.width*.3,box.y+box.height*.4);
  await peer.locator('#assignSubmit').waitFor();
  await peer.click('#reviewIssues');
  assert.match(await peer.innerText('#reviewError'),/draft/);
  await peer.locator('#draft').getByRole('button',{name:'Хэмжээс буруу байна'}).click();
  assert.equal(await peer.inputValue('#instruction'),'Хэмжээс буруу байна');
  await peer.click('#assignSubmit');
  await peer.locator('#assignSubmit').waitFor({state:'hidden'});
  await peer.click('#reviewIssues');
  await state(peer,1,'issues');
  await state(owner,1,'issues');
  await fit(peer);
  await shot(peer,'issues');
  await peer.click('#reviewNext');
  await peer.waitForFunction(()=>document.querySelector('#stage').dataset.sheet==='2' &&
    !document.querySelector('#stage').hasAttribute('aria-busy'));
  await peer.click('#reviewStart');
  await state(peer,2,'reviewing');
  await peer.fill('#reviewNote','Зөв');
  await peer.click('#reviewClear');
  await state(peer,2,'clear');
  await state(owner,2,'clear');
  assert.equal(await peer.innerText('#reviewTotal'),'2/2 reviewed');
  await owner.click('#closeSheetReview');
  await browsing(owner);
  await owner.click('#sheetReview');
  await state(owner,1,'issues');
  await state(owner,2,'clear');
  await peer.click('#sheetReview');
  await browsing(peer);
  await peer.click('#firstPage');
  await peer.locator('#stage[data-sheet="1"]').waitFor();
  await browsing(peer);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM sheet_reviews').get().n,4);
  console.log('PASS Review button and close control, Pan, note retention, browsing and re-entry without extra writes');
  await peer.goto(origin+'/');
  await peer.locator('.catalog-link[data-review=issues]').waitFor();
  console.log('PASS live review, member markup, unsaved draft guard, untouched next sheet, mixed PDF');
  await owner.locator('#reviewBy').filter({hasText:'Б. Сараа'}).waitFor();
  assert.match(await owner.innerText('#reviewBy'),/Хэмжээсийг/);
  await owner.click('#reviewStart');
  await state(owner,1,'reviewing');
  for (const width of [320,390,768,1024,1280]) {
    await owner.setViewportSize({width,height:840});
    await fit(owner);
    if ([320,1024,1280].includes(width)) await shot(owner,'review-'+width);
  }
  await owner.setViewportSize({width:390,height:840});
  await owner.click('#reviewClear');
  await state(owner,1,'clear');
  await owner.reload();
  await owner.locator('#stage .prepared-sheet').waitFor();
  await browsing(owner);
  await owner.click('#sheetReview');
  await state(owner,1,'clear');
  await owner.click('#reviewHistory');
  await owner.locator('#reviewEvents li').nth(3).waitFor();
  assert.match(await owner.innerText('#reviewEvents'),/Хэмжээсийг шалгана уу Давхардсан байна/);
  await shot(owner,'history');
  await owner.keyboard.press('Escape');
  await owner.click('#openReviewers');
  await owner.locator('#reviewersList tr').nth(1).waitFor();
  assert.match(await owner.innerText('#reviewersList tr:first-child'),/Сараа/);
  assert.equal(await owner.innerText('#reviewersList tr:first-child td:first-of-type'),'2');
  await fit(owner);
  await shot(owner,'leaders');
  await peer.reload();
  await peer.locator('.catalog-link[data-review=clear]').waitFor();
  await peer.click('#catalogReviewers');
  await peer.locator('#reviewersList tr').nth(1).waitFor();
  assert.equal(await peer.inputValue('#reviewScope'),'all');
  assert.deepEqual(errors,[]);
  console.log('PASS reload, history, rankings, all clear PDF, layouts from 320 to 1440 px');
} catch(e) {
  console.error(errors);
  for(const p of [peer,owner]) if (p) {
    await shot(p,'error-'+p.viewportSize().width);
    console.error((await p.innerText('body')).slice(0,600));
  }
  throw e;
} finally {
  await browser.close();
  sqlite.close();
}
