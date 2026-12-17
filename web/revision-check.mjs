import {reviewRegion} from './approval-queue.mjs';

const number=(manifest,page)=>manifest.sheet_names?.[page]?.number?.trim().toUpperCase();
const count=manifest=>manifest.total_pages??manifest.pages.length;
const label=(manifest,page)=>'Хуудас '+page+(number(manifest,page)?' · '+number(manifest,page):'');
const pages=manifest=>Array.from({length:count(manifest)},(_,index)=>index+1);

export function matchSheet(before,after,page){
  const code=number(before,page);
  if(!code)return page<=count(after)?{page,kind:'position'}:{kind:'missing'};
  const matches=pages(after).filter(n=>number(after,n)===code);
  if(!matches.length)return {kind:'missing'};
  if(matches.length>1||pages(before).filter(n=>number(before,n)===code).length>1)return {kind:'ambiguous'};
  return {page:matches[0],kind:'code'};
}
export function previousCorrections(revisions,issues,target){
  const index=revisions.findIndex(r=>r.id===target);
  if(index<0)return [];
  const earlier=new Set(revisions.slice(index+1).map(r=>r.id));
  return issues.filter(i=>earlier.has(i.revision_id)&&!i.deleted_at&&i.status!=='markup')
    .sort((a,b)=>a.correction_number-b.correction_number);
}
export function changedPixels(a,b){
  if(a.length!==b.length||!a.length)throw Error('Зургийн хэмжээ зөрж байна.');
  let changed=0;
  for(let i=0;i<a.length;i+=4){
    if(Math.max(Math.abs(a[i]-b[i]),Math.abs(a[i+1]-b[i+1]),Math.abs(a[i+2]-b[i+2]))>=32)changed++;
  }
  return changed;
}

const messages={
  missing:'Код таарсан хуудас олдсонгүй. Хуудсаа сонгоно уу.',
  ambiguous:'Зургийн код давхардсан байна. Хуудсаа сонгоно уу.',
  position:'Зургийн код байхгүй тул ижил дугаартай хуудсыг харуулав. Дарааллыг шалгана уу.',
  ratio:'Хуудасны харьцаа өөрчлөгдсөн байна. Байршлыг нягтална уу.',
  changed:'Хэсгийн дүрс өөрчлөгдсөн',
  same:'Хэсгийн дүрсэнд ялгаа илрээгүй',
  error:'Зургийг уншиж чадсангүй',
  manual:'Гараар сонгосон хуудас',
  code:'Зургийн код таарсан'
};

function crop(image,region,width,height){
  const canvas=document.createElement('canvas');
  canvas.width=width;canvas.height=height;
  const ctx=canvas.getContext('2d',{willReadFrequently:true});
  const {left,top,size}=region,w=image.naturalWidth,h=image.naturalHeight;
  ctx.fillStyle='white';ctx.fillRect(0,0,width,height);
  ctx.drawImage(image,left*w,top*h,size*w,size*h,0,0,width,height);
  return canvas;
}

function compare(issue,before,after){
  const w=before.naturalWidth,h=before.naturalHeight;
  const region=reviewRegion(issue.shape,{width:w,height:h});
  const scale=560/Math.max(w,h);
  const width=Math.max(1,Math.round(w*scale)),height=Math.max(1,Math.round(h*scale));
  const a=crop(before,region,width,height);
  const pair={a,region};
  if(!after)return pair;
  if(Math.abs(w*after.naturalHeight/(h*after.naturalWidth)-1)>.01){
    pair.b=crop(after,region,Math.round(560*after.naturalWidth/Math.max(after.naturalWidth,after.naturalHeight)),
      Math.round(560*after.naturalHeight/Math.max(after.naturalWidth,after.naturalHeight)));
    pair.result='ratio';
    return pair;
  }
  pair.b=crop(after,region,width,height);
  const pixels=canvas=>canvas.getContext('2d').getImageData(0,0,width,height).data;
  pair.result=changedPixels(pixels(a),pixels(pair.b))?'changed':'same';
  return pair;
}
function display(host,canvas,region){
  host.replaceChildren();
  if(!canvas)return;
  const pin=document.createElement('span');
  pin.style.left=100*(region.x-region.left)/region.size+'%';
  pin.style.top=100*(region.y-region.top)/region.size+'%';
  host.append(canvas,pin);
}

// A rolling pair of decoded previews per reader. Only text results survive a scan.
function reader(manifest,load,signal){
  let source,target;
  async function get(id,page,old){
    const key=id+'/'+page,cached=old?source:target;
    if(cached?.key===key)return cached.image;
    const image=new Image();
    await load(image,id,page,signal);
    signal.throwIfAborted();
    if(old)source={key,image};else target={key,image};
    return image;
  }
  return async (row,id)=>{
    const i=row.issue;
    const [before,after]=await Promise.all([manifest(i.revision_id),manifest(id)]);
    const match=row.manual?{kind:'manual',page:row.manual}:matchSheet(before,after,i.page);
    const [a,b]=await Promise.all([get(i.revision_id,i.page,true),match.page?get(id,match.page,false):null]);
    signal.throwIfAborted();
    const pair=compare(i,a,b);
    return {before,after,match,...pair,summary:[messages[match.kind],messages[pair.result]].filter(Boolean).join(' · ')};
  };
}

export function createRevisionCheck({$,state,load,manifest,showIssue,notify}){
  const dialog=$('revisionCheck'),select=$('checkIssue'),sheet=$('checkSheet');
  const progress=$('checkProgress'),feedback=$('checkResult'),retry=$('checkRetry');
  let current;
  function stop(){
    current?.abort.abort();
    current?.view?.abort();
    current=null;
    $('checkBefore').replaceChildren();
    $('checkAfter').replaceChildren();
    select.replaceChildren();
  }
  dialog.addEventListener('close',stop);
  function update(s){
    const {rows}=s;
    const done=rows.filter(r=>r.summary).length;
    progress.textContent=done+' / '+rows.length+' засвар шалгав · '+rows.filter(r=>r.changed).length+' хэсэгт ялгаа илэрсэн';
  }
  function option(row){
    const i=row.issue;
    row.option.textContent='#'+String(i.correction_number).padStart(2,'0')+' · '+i.instruction.slice(0,85)+(row.summary?' — '+row.summary:'');
  }
  function result(s,row,pair){
    row.changed=pair?.result==='changed';
    row.summary=pair?.summary??messages.error;
    option(row);
    update(s);
  }
  async function visit(index){
    const s=current;
    if(!s||!s.rows[index])return;
    s.view?.abort();
    const {signal}=s.view=new AbortController();
    s.index=index;
    const row=s.rows[index];
    select.selectedIndex=index;
    $('checkInstruction').textContent=row.issue.instruction;
    $('checkPrev').disabled=index===0;
    $('checkNext').disabled=index===s.rows.length-1;
    $('checkOriginal').textContent='';
    $('checkBefore').replaceChildren();
    $('checkAfter').replaceChildren();
    feedback.textContent='Хуудсуудыг бэлдэж байна…';
    sheet.replaceChildren();
    retry.hidden=true;
    try{
      const pair=await reader(s.manifest,load,signal)(row,s.target);
      if(signal.aborted||s!==current)return;
      result(s,row,pair);
      const {before,after,match,region,a,b}=pair;
      $('checkOriginal').textContent='Эх хувилбар '+row.version+' · '+label(before,row.issue.page);
      sheet.replaceChildren(new Option('Хуудас сонгох',''),...pages(after).map(n=>new Option(label(after,n),n)));
      sheet.value=match.page??'';
      display($('checkBefore'),a,region);
      display($('checkAfter'),b,region);
      feedback.textContent=row.summary;
      feedback.dataset.warning=String(!['code','manual'].includes(match.kind)||pair.result==='ratio');
    }catch(error){
      if(signal.aborted||s!==current)return;
      result(s,row,null);
      feedback.textContent=messages.error+' · '+error.message;
      retry.hidden=false;
    }
  }
  async function scan(s){
    const {signal}=s.abort;
    const read=reader(s.manifest,load,signal);
    const pending=s.rows.slice(1).sort((a,b)=>a.issue.revision_id.localeCompare(b.issue.revision_id)||a.issue.page-b.issue.page);
    for(const row of pending){
      if(signal.aborted)return;
      if(row.summary||s.rows[s.index]===row)continue;
      let pair;
      try{pair=await read(row,s.target);}catch{ /* Individual failures can be retried. */ }
      if(signal.aborted)return;
      if(s.rows[s.index]!==row&&!row.manual)result(s,row,pair);
      await new Promise(resolve=>setTimeout(resolve,30));
    }
  }
  function open(target,automatic=false){
    const {revisions,issues}=state();
    const checks=previousCorrections(revisions,issues,target);
    if(!checks.length){
      if(!automatic)$('compareMessage').textContent='Энэ хувилбараас өмнөх засвар алга.';
      return;
    }
    stop();
    const cache=new Map();
    const versions=new Map(revisions.map((r,index)=>[r.id,revisions.length-index]));
    $('checkTitle').textContent='Хувилбар '+versions.get(target)+' · Өмнөх засваруудыг тулгах';
    const rows=checks.map(issue=>({issue,version:versions.get(issue.revision_id),option:new Option()}));
    const s=current={target,rows,index:0,abort:new AbortController(),manifest:id=>{
      if(!cache.has(id))cache.set(id,manifest(id,s.abort.signal).catch(error=>{cache.delete(id);throw error;}));
      return cache.get(id);
    }};
    $('compareDialog').close();
    rows.forEach(option);
    select.replaceChildren(...rows.map(r=>r.option));
    dialog.showModal();
    update(s);
    void visit(0).then(()=>scan(s));
  }
  $('checkOpen').onclick=()=>open($('compareAfter').value);
  select.onchange=()=>visit(select.selectedIndex);
  sheet.onchange=()=>{
    current.rows[current.index].manual=Number(sheet.value);
    void visit(current.index);
  };
  $('checkPrev').onclick=()=>visit(current.index-1);
  $('checkNext').onclick=()=>visit(current.index+1);
  retry.onclick=()=>visit(current.index);
  $('checkShow').onclick=()=>{
    const row=current.rows[current.index];
    dialog.close();
    showIssue(row.issue).catch(error=>notify(error.message));
  };
  return {open};
}
