// Use a loopback Pages pilot with the migrations, pilot accounts and EndpointSmoke --serve.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { PDFDocument } from 'pdf-lib';

const baseURL='http://127.0.0.1:8080';
const {accounts}=JSON.parse(await readFile('.wrangler/accounts.local.json'));
const browser=await chromium.launch({channel:'msedge'});
try{
 const headers={'X-MGL-Review':'1'};
 async function login(id){
  const ctx=await browser.newContext({baseURL,viewport:{width:1380,height:890}});
  const {token}=accounts.find(a=>a.id===id);
  const result=await ctx.request.post('/api/login',{headers,data:{id,token}});
  assert.equal(result.status(),200);
  return ctx;
 }
 const owner=await login('reviewer'),employee=await login('architect');
 const site=owner.request;
 const suffix=randomUUID().slice(0,8),folder=randomUUID().replaceAll('-','');
 const title='Bridge '+suffix;
 const folderTitle='Plans '+suffix;
 assert.equal((await site.post('/api/folders',{headers,data:{id:folder,title:folderTitle}})).status(),200);
 const pdf=await PDFDocument.create();
 pdf.addPage([800,400]);
 const bytes=Buffer.from(await pdf.save());
 const url='/api/upload?'+new URLSearchParams({title,folder,entry:folder,share:'project'});
 const upload=()=>site.post(url,{headers:{...headers,'X-MGL-PDF-Pages':'1'},data:bytes});
 const {document,revision}=await (await upload()).json();
 assert(document);
 const issue=await (await site.post('/api/documents/'+document+'/issues',{headers,data:{
  assignee:'architect',revision,page:1,instruction:'Test element '+suffix,shape:{kind:'pin',points:[{x:.3,y:.4}]}
 }})).json();
 assert(issue.id);
 const zip=await site.get('/api/revit/MglReviewBridge.zip');
 assert.equal(zip.status(),200);
 assert.equal((await zip.body()).toString('ascii',0,2),'PK');
 const errors=[];
 async function viewer(ctx){
  const page=await ctx.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/bootstrap?*',async route=>{
   const response=await route.fetch(),data=await response.json();
   if(data.workspace)Object.assign(data.workspace.manifest,{preparation_state:'ready',prepared_pages:[[1,800,400,1]]});
   await route.fulfill({response,json:data});
  });
  await page.route('**/api/revisions/*/prepared/**',route=>route.fulfill({contentType:'image/png',
   body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jpX8AAAAASUVORK5CYII=','base64')}));
  await page.goto('/projects/'+document+'?issue='+issue.id);
  return page;
 }
 const page=await viewer(owner);
 page.on('response',r=>{if(['DELETE','PUT'].includes(r.request().method())&&!r.ok())errors.push(r.status());});
 await page.locator('#detail').getByText('Link Revit selection',{exact:true}).click();
 await page.locator('#detail .revit-open, #detail .revit-status:not(:empty)').first().waitFor();
 await page.locator('#detail .revit-open').waitFor({timeout:12000}).catch(async e=>{
  console.log(await page.locator('#detail .revit-status').textContent());throw e;
 });
 const linked=await (await employee.request.get('/api/issues/'+issue.id)).json();
 assert.equal(linked.revit.model,'a'.repeat(64));
 const other=await viewer(employee);
 await other.locator('#detail .revit-open').click();
 await other.getByText('Selected in Revit 2024',{exact:true}).waitFor();
 console.log('PASS add-in download, Edge to .NET endpoint, persisted link, second account opens linked target');
 await other.goto('/folders/'+folder);
 await other.getByRole('link',{name:title,exact:true}).waitFor();
 await other.locator('.catalog-more').click();
 assert.equal(await other.getByRole('menuitem',{name:'Delete'}).count(),0);
 await other.keyboard.press('Escape');
 await page.goto('/folders/'+folder);
 const remove={click:async()=>{
  await page.getByRole('button',{name:'Actions for '+title,exact:true}).click();
  await page.getByRole('menuitem',{name:'Delete'}).click();
 },waitFor:options=>page.getByRole('link',{name:title}).waitFor(options)};
 await remove.click();
 await page.getByRole('button',{name:'Cancel',exact:true}).click();
 await remove.waitFor();
 await page.goto('/');
 await page.setViewportSize({width:390,height:840});
 await page.getByRole('button',{name:'Actions for '+folderTitle,exact:true}).click();
 await page.getByRole('menuitem',{name:'Delete'}).click();
 await page.locator('#catalogDeleteSubmit').click();
 await remove.waitFor();
 assert(await page.evaluate(()=>window.document.documentElement.scrollWidth<=innerWidth));
 await remove.click();
 await page.locator('#catalogDeleteSubmit').click();
 await remove.waitFor({state:'detached'}).catch(async error=>{
  console.log(await page.locator('#catalogDeleteError').textContent());throw error;
 });
 assert.equal((await employee.request.get('/api/revisions/'+revision+'/original')).status(),404);
 assert.equal((await site.get('/api/issues/'+issue.id)).status(),404);
 assert.equal((await site.get('/api/documents/'+document+'/workspace')).status(),404);
 assert.equal((await upload()).status(),404);
 const ungrouped='/api/upload?'+new URLSearchParams({title,entry:folder,share:'project'});
 const publish=async()=> (await site.post(ungrouped,{headers:{...headers,'X-MGL-PDF-Pages':'1'},data:bytes})).json();
 const original=await publish();
 assert(original.document);
 assert.equal((await publish()).document,original.document);
 const catalog=await (await site.get('/api/documents')).json();
 const {version}=catalog.find(row=>row.id===original.document);
 assert.equal((await site.delete('/api/documents/'+original.document,{headers,data:{version}})).status(),200);
 const replacement=await publish();
 assert(replacement.document&&replacement.document!==original.document);
 console.log('PASS duplicate retries remain idempotent and a deliberate re-upload gets a new identity');
 assert.deepEqual(errors,[]);
 console.log('PASS owner only, Cancel, 390px folder removal preserves PDF, deletion blocks original, issue and workspace');
}finally{await browser.close();}
