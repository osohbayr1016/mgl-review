// All drawings, accounts and API responses here are synthetic, including in --live mode.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve, sep, extname} from 'node:path';
import {chromium} from 'playwright';
import {PDFDocument} from 'pdf-lib';

const live=process.argv.includes('--live'),root=resolve(process.argv[2]||'dist');
const origin='https://mgl-review.pages.dev',revision='b'.repeat(32);
const me={id:'owner',name:'Reviewer',role:'reviewer'};
const drawing={id:'a'.repeat(32),title:'Drawing set',owner:me.id};
const pdf=await PDFDocument.create();
const prepared_pages=Array.from({length:24},(_,i)=>{
  const size=i%2?[800,1000]:[1200,900];
  pdf.addPage(size).drawText('Sheet '+(i+1));
  return [i+1,...size,1];
});
const bytes=Buffer.from(await pdf.save());
const issues=[[1,.72,.66],[3,.4,.44],[24,.6,.4],[1,.3,.4],[2,.45,.55]].map(([page,x,y],n)=>{
  const anchor={x,y};
  return {id:String(n+1).repeat(32),document_id:drawing.id,revision_id:revision,page,
    instruction:'Location '+(n+1),author:me.id,status:'markup',shape:{kind:'pin',points:[anchor]},anchor,version:0};
});
Object.assign(issues[1],{status:'open',assignee:'other',reviewer:me.id,priority:'normal',
  history:[],comments:[],activity:[],attachments:[],correction_number:1});
const workspace={revision,manifest:{total_pages:prepared_pages.length,preparation_state:'ready',prepared_pages,bytes:bytes.length},
  members:[me.id,'other'],revisions:[{id:revision}],issues,seq:0};
const browser=await chromium.launch({channel:process.env.PLAYWRIGHT_BROWSER_CHANNEL||'msedge'});
try{
  const page=await browser.newPage({viewport:{width:1440,height:900},serviceWorkers:'block',reducedMotion:'no-preference'});
  page.setDefaultTimeout(6000);
  const errors=[],writes=[],fits=[];
  page.on('pageerror',e=>{errors.push(e.message);console.error(e.message);});
  const image=Buffer.from(await page.evaluate(()=>{
    const c=document.createElement('canvas'),ctx=c.getContext('2d');
    ctx.fillStyle='white';ctx.fillRect(0,0,300,150);ctx.strokeRect(12,12,276,126);
    return c.toDataURL().split(',')[1];
  }),'base64');
  const detail=Promise.withResolvers();
  await page.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url()),path=url.pathname;
    if(url.origin!==origin)return route.abort();
    if(request.method()!=='GET'){writes.push(path);return route.abort();}
    if(path==='/api/bootstrap')return route.fulfill({json:{me,employees:[me,{id:'other',role:'employee',name:'Peer'}],
      documents:[drawing],documentId:drawing.id,workspace}});
    if(path==='/api/issues/'+issues[1].id){
      await detail.promise;
      return route.fulfill({json:issues[1]});
    }
    if(path.endsWith('/original')){
      const range=/^bytes=(\d+)-(\d+)$/.exec(request.headers().range);
      if(!range)return route.abort();
      const start=Number(range[1]),end=Number(range[2]);
      return route.fulfill({status:206,contentType:'application/pdf',body:bytes.subarray(start,end+1),
        headers:{'Content-Range':'bytes '+start+'-'+end+'/'+bytes.length}});
    }
    if(path.includes('/prepared/')){
      if(path.endsWith('/fit.png'))fits.push(Number(path.split('/').at(-2)));
      return route.fulfill({contentType:'image/png',body:image});
    }
    if(path.startsWith('/api/'))return route.fulfill({json:path.endsWith('/changes')?{events:[],to:0}:[]});
    if(live)return route.continue();
    const file=resolve(root,path.startsWith('/static/')?'.'+path:'index.html');
    if(!file.startsWith(root+sep))return route.abort();
    const types={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.svg':'image/svg+xml'};
    const body=await readFile(file).catch(()=>null);
    return body?route.fulfill({body,contentType:types[extname(file)]||'application/octet-stream'}):route.fulfill({status:404});
  });
  await page.goto(origin+'/projects/'+drawing.id);
  await page.locator('#stage .prepared-sheet').waitFor();
  await page.click('#myMarkups');
  const select=async index=>{
    if(await page.locator('#reviewBack').isVisible())await page.click('#reviewBack');
    await page.evaluate(issue=>{
      const view=document.querySelector('#viewport'),frame=document.querySelector('#sheetFrame');
      const target=document.querySelector('[data-sheet="'+issue.page+'"]'),{x,y}=issue.anchor;
      const read=()=>{
        const v=view.getBoundingClientRect(),b=target.getBoundingClientRect();
        const cx=v.left+view.clientWidth/2,cy=v.top+view.clientHeight/2;
        const turned=target.style.getPropertyValue('--sheet-rotation')==='90deg';
        const dx=b.left+b.width*(turned?1-y:x)-cx,dy=b.top+b.height*(turned?x:y)-cy;
        return {time:Math.round(performance.now()-start),scale:+frame.style.getPropertyValue('--sheet-zoom'),
          left:view.scrollLeft,top:view.scrollTop,offset:Math.hypot(dx,dy),
          middle:+document.elementFromPoint(cx,cy)?.closest('.sheet-stage')?.dataset.sheet||0};
      };
      const start=performance.now(),samples=window.samples=[read()];
      function tick(){
        if(samples!==window.samples)return;
        samples.push(read());
        if(performance.now()-start<1500)requestAnimationFrame(tick);
      }
      [...document.querySelectorAll('#issueList button.issue')].find(b=>b.textContent.includes(issue.instruction)).click();
      requestAnimationFrame(tick);
    },issues[index]);
  };
  const landed=async index=>{
    await page.waitForFunction(()=>window.samples.at(-1).offset<1&&window.samples.at(-1).scale===2.5).catch(async error=>{
      console.error(await page.evaluate(()=>({last:window.samples.at(-1),toast:document.querySelector('#toast').textContent})));
      throw error;
    });
    await page.locator('#detail[data-issue="'+issues[index].id+'"]:visible').waitFor();
    await page.locator('#stage[data-sheet="'+issues[index].page+'"] .prepared-sheet').waitFor();
    const samples=await page.evaluate(()=>window.samples);
    const last=samples.findIndex(s=>s.scale===2.5&&s.offset<1);
    const frames=samples.slice(0,last+1),end=frames.at(-1);
    console.log('Sheet',issues[index].page,'frames',last,'elapsed ms',end.time,'center error px',end.offset.toFixed(2));
    return frames;
  };
  await select(0);
  const same=await landed(0);
  assert.ok(same.filter(s=>s.scale>same[0].scale&&s.scale<2.5&&s.left>0).length>=3,'missing slide and zoom');
  await select(1);
  await page.waitForFunction(()=>window.samples.some(s=>s.middle===2));
  detail.resolve();
  const across=await landed(1),middle=across.find(s=>s.middle===2);
  assert.ok(middle.scale<2.5&&across.some(s=>s.middle===3&&s.scale>middle.scale&&s.scale<2.5));
  const seen=fits.length;
  await select(2);
  const far=await landed(2);
  assert.ok(far.some(s=>s.middle>3&&s.middle<24)&&far.at(-1).time<1200);
  assert.ok(!fits.slice(seen).some(n=>n>4&&n<23),'full-size images requested in passing');
  await select(3);
  await page.waitForFunction(()=>window.samples.at(-1).middle>0&&window.samples.at(-1).middle<23);
  await page.locator('#viewport').dispatchEvent('wheel',{deltaY:30});
  const position=()=>page.evaluate(()=>window.samples.at(-1)).then(({left,top,scale})=>[left,top,scale]);
  await page.waitForFunction(()=>window.samples.at(-1).time>500);
  const stopped=await position();
  await page.waitForFunction(()=>window.samples.at(-1).time>900);
  assert.deepEqual(await position(),stopped);
  assert.notEqual(stopped[2],2.5);
  await select(0);
  await page.waitForFunction(()=>window.samples.length>=4);
  await select(4);
  await landed(4);
  await page.click('#rotate');
  await page.waitForFunction(()=>!document.querySelector('.turning-sheets'));
  await select(4);
  await landed(4);
  await page.click('#singlePage');
  await select(2);
  const single=await landed(2);
  assert.ok(single.some(s=>s.middle>2&&s.middle<24));
  assert.equal(await page.locator('.sheet-stage:not([hidden])').count(),1);
  await page.emulateMedia({reducedMotion:'reduce'});
  await select(3);
  const direct=await landed(3);
  assert.equal(direct.length,2,'reduced motion must land by the first frame');
  assert.deepEqual(errors,[]);
  assert.deepEqual(writes,[]);
  console.log('PASS My markups, delayed correction, scroll then zoom, interruption, rotation, single page and reduced motion');
}finally{await browser.close();}
