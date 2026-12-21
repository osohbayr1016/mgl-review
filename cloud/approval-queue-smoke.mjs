// Run with a Pages dist directory. --live uses public UI assets and local synthetic API requests.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright';
import {fixture,doc,revision,issue} from './layer-fixture.mjs';

const dist=resolve(process.argv[2]||'dist'),live=process.argv.includes('--live');
const {default:worker}=await import(pathToFileURL(resolve(dist,'_worker.js')));
const {request,sqlite}=await fixture(worker);
const corrected='d'.repeat(32),second='e'.repeat(32);
sqlite.exec(`UPDATE accounts SET name='Б. Бат' WHERE id='peer';
  UPDATE issues SET instruction='Хаалганы байрлалыг 300 мм шилжүүлэх',priority='high' WHERE id='${issue}';
  INSERT INTO assets VALUES('revised.pdf','peer',123,1,'2026-12-14');
  INSERT INTO revisions VALUES('${corrected}','${doc}','peer','revised.pdf','newhash',1,'2026-12-14');
  INSERT INTO review_prepared_pages(revision,page,width,height,scale) VALUES('${corrected}',1,600,800,1);
  UPDATE review_preview_jobs SET state='ready';
  INSERT INTO issues(id,document_id,revision_id,page,instruction,shape,assignee,reviewer,priority,status,version,event)
    VALUES('${second}','${doc}','${revision}',1,'Ханын хэмжээ','{"kind":"pin","points":[{"x":0.03,"y":0.01}]}',
    'peer','owner','normal','open',0,'{"recipient":"peer","actor":"owner","after":"open"}');`);
const transition=async(id,actor,version,target,extra={})=>{
  const response=await request('issues/'+id+'/transition',actor,'POST',{version,target,...extra});
  assert.equal(response.status,200,await response.text());
};
sqlite.exec('UPDATE revisions SET pages=2');
for(const id of [revision,corrected])sqlite.prepare('INSERT INTO review_prepared_pages(revision,page,width,height,scale) VALUES(?,2,600,800,1)').run(id);
const pin=(page,x)=>({kind:'pin',page,points:[{x,y:.55}]});
sqlite.prepare('UPDATE issues SET shape=? WHERE id=?').run(JSON.stringify({...pin(1,.6),additional:[pin(2,.3),pin(2,.7)]}),issue);
await transition(issue,'peer',0,'pending_approval',{note:'Заасан хэмжээгээр шилжүүлсэн.',evidence:corrected});
await transition(second,'peer',0,'pending_approval',{note:'Хэмжээг шинэчилсэн.'});
const third=await request('documents/'+doc+'/issues','owner','POST',{
  revision,page:1,shape:{kind:'pin',points:[{x:.7,y:.4}]},instruction:'Check clearance',assignee:'peer'
});
assert.equal(third.status,200);
const browser=await chromium.launch({channel:process.env.PLAYWRIGHT_BROWSER_CHANNEL||'msedge'});
const origin='https://mgl-review.pages.dev',errors=[],posts=[];
try{
  const page=await browser.newPage({viewport:{width:1360,height:850},serviceWorkers:'block'});
  // Replace the fixture's 1px PNGs with two distinguishable landscape sheets.
  const drawings=await page.evaluate(()=>[0,36].map(shift=>{
    const sheet=document.createElement('canvas');
    sheet.width=1600;
    sheet.height=1000;
    const ctx=sheet.getContext('2d');
    ctx.fillStyle='white';
    ctx.fillRect(0,0,1600,1000);
    ctx.fillStyle='#354453';
    ctx.fillRect(0,550,1600,14);
    ctx.fillRect(830,0,14,550);
    ctx.fillStyle='white';
    ctx.fillRect(900+shift,550,90,14);
    ctx.strokeStyle='#354453';
    ctx.lineWidth=2;
    ctx.beginPath();
    ctx.moveTo(900+shift,550);
    ctx.arc(900+shift,550,90,-Math.PI/2,0);
    ctx.stroke();
    return sheet.toDataURL().split(',')[1];
  }));
  page.setDefaultTimeout(10000);
  page.on('pageerror',error=>errors.push(error.message));
  let failPreview=true,actor='owner';
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname.startsWith('/api/')){
      if(failPreview&&url.pathname.includes(corrected+'/prepared/'))return route.fulfill({status:503});
      if(url.pathname.endsWith('/transition'))posts.push(req.postDataJSON());
      const res=await request(url.pathname.slice(5)+url.search,actor,req.method(),req.postData()?req.postDataJSON():undefined);
      if(res.ok&&url.pathname.endsWith('/fit.png')){
        return route.fulfill({contentType:'image/png',body:Buffer.from(drawings[Number(url.pathname.includes(corrected))],'base64')});
      }
      return route.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body:Buffer.from(await res.arrayBuffer())});
    }
    if(req.method()!=='GET')return route.abort();
    if(live)return route.continue();
    const file=url.pathname.startsWith('/static/')?url.pathname:'/index.html';
    const type=file.endsWith('.html')?'text/html':file.endsWith('.css')?'text/css':
      file.endsWith('.svg')?'image/svg+xml':file.endsWith('.json')?'application/json':'text/javascript';
    return route.fulfill({body:await readFile(dist+file),contentType:type});
  });
  const ui=key=>page.locator('#approval'+key);
  await page.goto(origin+'/?issue='+issue);
  await page.locator('#reviewBack').click();
  const cards=page.locator('#issueList .issue');
  const numbers=()=>cards.locator('.correction-ref').allTextContents();
  const green=card=>card.evaluate(node=>{
    const [r,g,b]=getComputedStyle(node).backgroundColor.match(/\d+/g).map(Number);
    return g>r&&g>b;
  });
  assert.deepEqual(await numbers(),['01','02','03']);
  assert.equal(await green(cards.first()),false);
  await page.locator('#myWork').click();
  await ui('Open').click();
  await ui('Retry').waitFor();
  assert(await ui('Submit').isHidden());
  failPreview=false;
  await ui('Retry').click();
  await ui('Submit').waitFor();
  assert.equal(await ui('Progress').innerText(),'01 / 02');
  assert.equal(await ui('Person').innerText(),'Б. Бат');
  assert.equal(await ui('Note').innerText(),'Заасан хэмжээгээр шилжүүлсэн.');
  const sheets=page.locator('.approval-crop img');
  assert.deepEqual(await sheets.evaluateAll(nodes=>nodes.map(img=>img.getAttribute('src'))),
    [revision,corrected].map(id=>'/api/revisions/'+id+'/prepared/1/fit.png'));
  assert((await sheets.first().boundingBox()).width>(await ui('Before').boundingBox()).width);
  if(process.env.MGL_REVIEW_SHOTS)await ui('Queue').screenshot({path:process.env.MGL_REVIEW_SHOTS+'/queue.png'});
  await ui('Fit').click();
  assert.equal(await sheets.first().evaluate(img=>img.style.width),'100%');
  assert.equal(await page.locator('#approvalBefore .approval-crop span').count(),1);
  await ui('Drawing').locator('select').selectOption({index:1});
  await ui('Submit').waitFor();
  assert.deepEqual(await sheets.evaluateAll(nodes=>nodes.map(img=>img.getAttribute('src'))),
    [revision,corrected].map(id=>'/api/revisions/'+id+'/prepared/2/fit.png'));
  assert.equal(await page.locator('#approvalBefore .approval-crop span').count(),2);
  await ui('Submit').click();
  await ui('After').getByText('Зассан PDF илгээгүй.').waitFor();
  assert.equal(await ui('Progress').innerText(),'02 / 02');
  assert.deepEqual(await numbers(),['02','03','01']);
  assert.equal(await green(cards.first()),false);
  assert.equal(await green(cards.last()),true);
  await ui('Previous').click();
  await ui('Next').waitFor();
  assert(await ui('Submit').isHidden());
  await ui('Next').click();
  await page.setViewportSize({width:375,height:780});
  await ui('Request').click();
  await ui('Submit').click();
  assert.equal(posts.length,1);
  assert(await ui('Queue').evaluate(node=>node.scrollWidth===node.clientWidth));
  await ui('Reason').fill('Өргөнийг нягтална уу.');
  if(process.env.MGL_REVIEW_SHOTS)await ui('Queue').screenshot({path:process.env.MGL_REVIEW_SHOTS+'/mobile.png'});
  await ui('Submit').click();
  await ui('Done').waitFor();
  assert.deepEqual(posts,[{version:1,target:'approved'},{version:1,target:'revision_requested',reason:'Өргөнийг нягтална уу.'}]);
  await ui('Done').click();
  await ui('Open').waitFor({state:'hidden'});
  await transition(second,'peer',2,'pending_approval',{note:'Шинэ тайлбар'});
  await page.keyboard.press('Escape');
  await page.locator('#myWork').click();
  await ui('Open').click();
  await ui('Submit').waitFor();
  assert.equal(await ui('Note').innerText(),'Шинэ тайлбар');
  await transition(second,'owner',3,'approved');
  await ui('Submit').click();
  await ui('Retry').click();
  await ui('Next').waitFor();
  assert(await ui('Submit').isHidden());
  assert.deepEqual(await numbers(),['03','01','02']);
  assert.equal(await green(cards.last()),true);
  actor='peer';
  await page.goto(origin+'/?issue='+(await third.json()).id);
  await page.locator('#reviewBack').click();
  assert.equal(await page.locator('#myMarkups').getAttribute('aria-pressed'),'true');
  assert.deepEqual(await numbers(),['03','01','02']);
  assert.equal(await green(cards.first()),false);
  assert.equal(await green(cards.nth(1)),true);
  await page.locator('#toggleFilters').click();
  await page.locator('#filter').selectOption('approved');
  assert.deepEqual(await numbers(),['01','02']);
  await page.locator('#filter').selectOption('mine');
  assert.deepEqual(await numbers(),['03','01','02']);
  assert.deepEqual(errors,[]);
  console.log('PASS approval queue, preview retry, history, mobile rework, stale submission, green Done cards last for reviewer and assignee');
}finally{
  await browser.close();
  sqlite.close();
}
