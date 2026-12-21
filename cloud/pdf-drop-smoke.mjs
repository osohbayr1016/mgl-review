// Exercise the real PDF inspector and upload client. Never send fixture data to production.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve, sep, extname } from 'node:path';
import { chromium } from 'playwright';
import { PDFDocument } from 'pdf-lib';

const live = process.argv[2] === '--live';
const root = resolve(process.argv[2] || 'dist');
const origin = live ? 'https://mgl-review.pages.dev' : 'http://127.0.0.1:18596';
const id = 'd'.repeat(32), revision = 'c'.repeat(32), folder = 'f'.repeat(32);
const me = {id:'tester',role:'reviewer',name:'Test',projects:{'mgl:1':[], 'mgl:2':[]}};
const drawing = {id,title:'Test drawing',owner:me.id,erp_project:'mgl:1'};
const group = {id:folder,title:'Test folder',owner:me.id,erp_project:'mgl:2'};
const manifest = {total_pages:1,bytes:1024,preparation_state:'ready',prepared_pages:[[1,800,620,1]]};
const workspace = {revision,manifest,members:[me.id],revisions:[{id:revision}],issues:[],seq:0};
const pdf = await PDFDocument.create();
pdf.addPage([800,620]);
const buffer = Buffer.from(await pdf.save());
const file = name => ({name,mimeType:'application/pdf',buffer});
const errors = [], uploads = [], started = new Map(), prepared = [];
const browser = await chromium.launch({channel:process.platform==='win32'?'msedge':undefined});
try {
  const page = await browser.newPage({baseURL:origin,serviceWorkers:'block'});
  page.setDefaultTimeout(10000);
  page.on('pageerror', e => errors.push(e.message));
  await page.routeWebSocket('**/*', ws => ws.close());
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), p = url.pathname;
    if(url.origin!==origin)return route.abort();
    const json = value => route.fulfill({json:value});
    if(p==='/api/bootstrap')return json({me,employees:[me],documents:[drawing],folders:[group],workspace,documentId:id});
    if(p==='/api/auth/config')return json({mode:'erp',pdfLimit:2**31,pdfPartSize:8*1024**2});
    // Every PDF uses the multipart protocol, whatever its size.
    if(p==='/api/pdf-uploads'&&req.method()==='POST'){
      const body=req.postDataJSON();
      started.set(body.id,{query:Object.fromEntries(url.searchParams),pages:String(body.pages),parts:[]});
      return json({id:body.id,partSize:8*1024**2,uploadedParts:[]});
    }
    const part=/^\/api\/pdf-uploads\/([a-f0-9]{32})\/(parts\/(\d+)|complete)$/.exec(p);
    if(part&&part[3]){
      started.get(part[1]).parts[Number(part[3])-1]=req.postDataBuffer();
      return json({number:Number(part[3])});
    }
    if(part){
      const {parts,...upload}=started.get(part[1]);
      uploads.push({...upload,body:Buffer.concat(parts)});
      return json({document:id,revision});
    }
    if(p.includes('/prepared/')&&req.method()==='PUT'){
      prepared.push(p);
      return json({page:1,prepared:1,total:1});
    }
    if(p==='/api/documents')return json([drawing]);
    if(p.includes('/prepared/'))return route.fulfill({contentType:'image/png',body:Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jpX8AAAAASUVORK5CYII=', 'base64')});
    if(p.endsWith('/manifest'))return json(manifest);
    if(p.endsWith('/workspace'))return json(workspace);
    if(p.startsWith('/api/'))return json([]);
    if(req.method()!=='GET')return route.abort();
    if(live)return route.continue();
    const path = resolve(root,p.startsWith('/static/')?'.'+p:'index.html');
    if(!path.startsWith(root+sep))return route.abort();
    const types = {'.js':'text/javascript','.mjs':'text/javascript','.html':'text/html','.css':'text/css','.svg':'image/svg+xml'};
    const body = await readFile(path).catch(()=>null);
    return body?route.fulfill({body,contentType:types[extname(path)]}):route.fulfill({status:404});
  });
  const go = async path => {
    await page.goto(path);
    await page.locator('#app:visible').waitFor();
  };
  const drop = (selector,files) => page.locator(selector).drop({files});
  const count = () => page.locator('#batchFileList li').count();
  await go('/');
  await page.locator('.pdf-drop-hint').waitFor();
  await page.evaluate(()=>{
    const dataTransfer=new DataTransfer();
    dataTransfer.items.add(new File(['x'],'a.pdf'));
    const send=(type,target)=>target.dispatchEvent(new DragEvent(type,{dataTransfer,bubbles:true,cancelable:true}));
    const parent=document.querySelector('#catalog'), child=document.querySelector('#catalogTitle');
    send('dragenter',parent);send('dragenter',child);send('dragleave',parent);
    if(!document.querySelector('[data-pdf-drop]'))throw Error('Lost drag preview');
    send('dragleave',child);
    if(document.querySelector('[data-pdf-drop]'))throw Error('Stuck preview');
    if(!parent.dispatchEvent(new DragEvent('dragover',{dataTransfer:new DataTransfer(),cancelable:true,bubbles:true})))
      throw Error('Intercepted non-file drag');
  });
  await drop('#catalogTitle',file('Plan.PDF'));
  assert.equal(await page.inputValue('#batchDrawingName'),'Plan');
  await page.selectOption('#batchProject','mgl:2');
  await drop('#batchForm',[file('Next.pdf'),{name:'bad.txt',mimeType:'text/plain',buffer}]);
  assert.equal(await count(),1);
  assert.match(await page.textContent('#batchMessage'),/only non-empty PDF/);
  await drop('#batchForm',[file('Section.pdf'),file('Detail.pdf')]);
  assert.equal(await count(),3);
  assert.equal(await page.inputValue('#batchProject'),'mgl:2');
  assert.equal(uploads.length,0);
  await page.click('#batchClose');
  await page.click('#catalogUpload');
  await page.setInputFiles('#batchFiles',file('Picked.pdf'));
  assert.equal(await count(),1);
  await page.click('#batchClose');
  console.log('PASS drag feedback, mixed files, append, project selection, cancel and file picker');
  await go('/folders/'+folder);
  await drop('#catalog',[file('Plan.pdf'),file('Section.pdf')]);
  await page.click('#batchSubmit');
  await drop('#batchForm',file('Late.pdf'));
  await page.getByText('2 of 2 PDFs uploaded.',{exact:true}).waitFor();
  assert.deepEqual(uploads.map(u=>u.query.title),['Plan','Section']);
  for(const {query,pages,body} of uploads){
    assert.equal(query.project,group.erp_project);
    assert.equal(query.folder,folder);
    assert.equal(pages,'1');
    assert.deepEqual(body,buffer);
  }
  // Sheets were rendered from the local files during the upload.
  assert.equal(prepared.length,2);
  console.log('PASS folder, two inspected PDFs, original bytes, locked queue, sheets prepared during upload');
  group.owner='other';
  await go('/folders/'+folder);
  await drop('#catalog',file('Blocked.pdf'));
  assert.equal(await page.locator('dialog[open], [data-pdf-drop], .pdf-drop-hint:visible').count(),0);
  me.role='employee';
  await go('/');
  await drop('#catalog',file('Blocked.pdf'));
  assert.equal(await page.locator('dialog[open]').count(),0);
  await go('/projects/'+id);
  await page.locator('#stage .prepared-sheet').first().waitFor();
  await drop('#viewport',[file('A.pdf'),file('B.pdf')]);
  assert.match(await page.textContent('#uploadMessage'),/one PDF/);
  await drop('#uploadDialog',file('Corrected.pdf'));
  assert.equal(await page.textContent('#uploadForm .file-name'),'Corrected.pdf');
  assert(await page.isChecked('#asRevision') && await page.isDisabled('#asRevision'));
  assert.equal(uploads.length,2);
  assert.deepEqual(errors,[]);
  console.log('PASS restricted catalogs, viewer single-file revision and confirmation');
} finally {
  await browser.close();
}
