// Exercise the actual workspace overlay over a synthetic, dense engineering sheet.
import assert from 'node:assert/strict';

export async function checkMarkupText({page,workspace,drawing,actor,ready,url}){
  const {manifest,revision}=workspace;
  const original=manifest.prepared_pages[0];
  manifest.prepared_pages[0]=[1,2200,1600,1];
  const annotations=[
    ['text','Хаалганы хэмжээг шалгах',[[.13,.21]]],
    ['text','А-01 · 900 мм',[[.98,.04]]],
    ['textbox','Зүсэлт Б-Б',[[.12,.44],[.35,.55]]],
    ['callout','Тэнхлэгийг тулгах',[[.46,.37],[.61,.48]]],
    ['sticky','Өндөр 3200 мм',[[.18,.77]]],
    ['cloudCallout','Хэмжээсийг засах',[[.48,.68],[.6,.77],[.71,.80]]],
    ['text','Шугамын байрлалыг шалгаж\nдахин хэмжих',[[.96,.98]]]
  ];
  workspace.issues=annotations.map(([kind,instruction,coords],i)=>{
    const points=coords.map(([x,y])=>({x,y}));
    return {shape:{kind,points},instruction,anchor:points[0],page:1,document_id:drawing.id,revision_id:revision,
      ...(i===6?{correction_number:7}:{}),
      status:'markup',author:actor,id:String(i+1).repeat(32),version:0,layer_id:'base'};
  });
  const before=JSON.stringify(workspace.issues);
  await page.goto(url);await ready();
  await page.evaluate(()=>{
    const canvas=document.createElement('canvas');
    canvas.width=2200;canvas.height=1600;
    const c=canvas.getContext('2d');
    c.fillStyle='white';c.fillRect(0,0,2200,1600);
    for(let x=40;x<2200;x+=285)for(let y=28;y<1600;y+=150){
      c.strokeStyle='#384653';c.lineWidth=3;c.strokeRect(x,y,285,150);
      c.lineWidth=1;c.strokeRect(x+6,y+6,273,138);
      c.beginPath();c.arc(x+64,y+144,65,-Math.PI/2,0);c.stroke();
      c.fillStyle='#273541';c.font='20px Arial';c.fillText('A-02    3200',x+115,y+68);
    }
    c.fillStyle='#b02121';c.fillRect(180,304,950,48);
    document.querySelector('#tiles').append(canvas);
  });
  const capture=async name=>{
    const path=process.env.MGL_MARKUP_SCREENSHOT?.replace('fail.png',name+'.png');
    if(path)await page.locator('#stage').screenshot({path,animations:'disabled'});
  };
  const marks=page.locator('#overlay > [data-issue]');
  assert.equal(await marks.count(),annotations.length);
  const measure=()=>marks.evaluateAll(nodes=>nodes.map(node=>{
    const text=node.querySelector('text'),matrix=text.getScreenCTM(),font=getComputedStyle(text);
    const sheet=document.querySelector('#stage').getBoundingClientRect(),rect=node.getBoundingClientRect();
    const paper=node.querySelector('rect');
    const texts=[...node.querySelectorAll('.markup-note text')].map(t=>t.getBoundingClientRect());
    const box=paper?.getBoundingClientRect();
    return {kind:node.dataset.kind,size:Math.round(parseFloat(font.fontSize)*Math.hypot(matrix.a,matrix.b)*10)/10,
      weight:Number(font.fontWeight),color:font.fill,paper:paper?.getAttribute('fill'),
      fits:!!box&&texts.every(t=>t.left>=box.left-1&&t.top>=box.top-1&&t.right<=box.right+1&&t.bottom<=box.bottom+1),
      inside:rect.left>=sheet.left-1&&rect.top>=sheet.top-1&&rect.right<=sheet.right+1&&rect.bottom<=sheet.bottom+1};
  }));
  await capture('text-light');
  const initial=await measure();
  console.log('Text at fit',await page.locator('#zoomLevel').textContent(),initial.map(v=>v.size));
  await page.click('#darkDrawing');await capture('text-dark');
  assert.deepEqual(await measure(),initial);
  await page.click('#darkDrawing');
  for(const mark of initial){
    assert(mark.size>=14&&mark.weight>=600&&mark.inside&&mark.fits,JSON.stringify(mark));
    assert.equal(mark.color,'rgb(23, 43, 68)');
  }
  assert.equal(await marks.first().getAttribute('stroke'),'#dc2626');
  const separate=async(a,b)=>{
    const [x,y]=await Promise.all([a.boundingBox(),b.boundingBox()]);
    return x.x+x.width<=y.x||y.x+y.width<=x.x||x.y+x.height<=y.y||y.y+y.height<=x.y;
  };
  assert(await separate(marks.nth(1),page.locator('.place-emoji')),'emoji control covers upper note');
  assert(await separate(marks.last().locator('.markup-note'),marks.last().locator('.correction-number')),'number covers lower note');
  await page.click('#minus');
  assert((await measure())[0].size>=14);
  await page.click('#rotate');
  await page.locator('#sheetFrame:not(.turning-sheets)').waitFor();
  assert((await measure()).filter(v=>v.kind==='text').every(v=>v.inside&&v.fits&&v.size>=14));
  await page.click('#rotateLeft');
  await page.locator('#sheetFrame:not(.turning-sheets)').waitFor();
  await page.click('#fit');
  await page.locator('[data-tool="select"]').click();
  await marks.first().locator('text').first().click();
  await page.locator('#detail').waitFor();
  assert((await page.locator('#detail').innerText()).includes(annotations[0][1]));
  assert.equal(JSON.stringify(workspace.issues),before);
  const long='Б-Б огтлол\n'+'ӨҮШ'.repeat(60);
  workspace.issues=[{...workspace.issues[0],instruction:long}];
  await page.goto(url);await ready();
  const preview=marks.first().locator('.markup-note');
  await preview.waitFor();
  assert.equal(await preview.getAttribute('aria-label'),long);
  const lines=await preview.locator('text').allTextContents();
  assert.equal(lines.length,4);
  assert.equal(lines[0],'Б-Б огтлол');
  assert(lines.at(-1).endsWith('…'));
  assert((await measure())[0].fits);
  await page.locator('[data-tool="select"]').click();
  await preview.locator('text').first().click();
  await page.locator('#detail').waitFor();
  assert((await page.locator('#detail').innerText()).includes('ӨҮШ'.repeat(60)));
  manifest.prepared_pages[0]=original;
  workspace.issues=[];
  console.log('PASS readable saved text, boxes and notes at fit, dark mode, sheet edges, rotation and selection');
}
