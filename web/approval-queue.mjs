import {bounds,world} from './markup-geometry.mjs';
import {taskShapes,taskSheets} from './markup-model.mjs';

export function pendingReviews(items,actor){
  return items.filter(i=>actor.role==='reviewer'&&i.reviewer===actor.id&&i.assignee!==actor.id&&
    i.status==='pending_approval'&&!i.deleted_at);
}

export function completionNote(issue){
  return issue.history.findLast(e=>e.after==='pending_approval'&&!e.kind?.startsWith('revit_'))?.note;
}

// Use one normalized crop on both sheets. Keep edge pins inside the visible area.
export function reviewRegion(shape,page){
  const parts=taskShapes(shape).map(part=>world(part,page,true));
  const b=bounds(parts.flat());
  const x=b.x/page.width,y=b.y/page.height;
  const size=Math.min(1,Math.max(.24,1.5*b.width/page.width,1.5*b.height/page.height));
  const start=center=>Math.min(1-size,Math.max(0,center-size/2));
  const region={left:start(x),top:start(y),size,x,y};
  if(parts.length>1)region.marks=parts.map(points=>{
    const center=bounds(points);
    return {x:center.x/page.width,y:center.y/page.height};
  });
  return region;
}

export function reviewMarkers(region,full=false){
  const {left,top,size}=full?{left:0,top:0,size:1}:region;
  return (region.marks??[region]).map(point=>{
    const marker=document.createElement('span');
    marker.style.left=100*(point.x-left)/size+'%';
    marker.style.top=100*(point.y-top)/size+'%';
    return marker;
  });
}

function showSheet(panel,image,region,full){
  const {left,top,size}=full?{left:0,top:0,size:1}:region;
  const frame=document.createElement('div');
  frame.className='approval-crop';
  frame.style.setProperty('--ratio',image.naturalWidth/image.naturalHeight);
  image.style.width=100/size+'%';
  image.style.left=-100*left/size+'%';
  image.style.top=-100*top/size+'%';
  frame.append(image,...reviewMarkers(region,full));
  panel.replaceChildren(frame);
}

export function createApprovalQueue({$,api,name,change,evidenceLink,refreshWork,user,load}){
  const control=key=>$('approval'+key);
  const dialog=control('Queue'),message=control('Message'),content=control('Content');
  const previous=control('Previous'),next=control('Next'),retry=control('Retry');
  const request=control('Request'),submit=control('Submit'),reason=control('Reason');
  const feedback=control('Feedback'),fit=control('Fit'),before=control('Before'),after=control('After');
  let items=[],index=0,controller,current,saving=false,ready=false;
  const count=n=>String(n).padStart(2,'0');
  function update(rows){
    const total=pendingReviews(rows,user()).length;
    control('Open').hidden=!total;
    control('Count').textContent=total;
  }
  function editReason(editing){
    feedback.hidden=!editing;
    request.textContent=editing?'Болих':'Дахин засуулах';
    control('Label').textContent=editing?'Хүсэлт илгээх':'Батлах, дараагийн';
    submit.hidden=!editing&&!ready;
    retry.disabled=editing;
    message.textContent='';
    if(editing)reason.focus();
  }
  function reset(){
    controller?.abort();
    controller=new AbortController();
    current=null;
    ready=false;
    content.hidden=next.hidden=request.hidden=submit.hidden=retry.hidden=control('Done').hidden=true;
    previous.disabled=index===0;
    reason.value='';
    editReason(false);
    fit.onclick=null;
    fit.setAttribute('aria-pressed','false');
    fit.textContent='Бүтэн хуудас';
    control('Warning').hidden=true;
    before.replaceChildren();
    after.replaceChildren();
    dialog.querySelector('.approval-body').scrollTop=0;
    return controller.signal;
  }
  async function previews(issue,signal){
    const original=new Image(),corrected=new Image();
    original.alt='Засварын өмнөх зураг';
    corrected.alt='Илгээсэн засвар';
    before.textContent='Зураг ачаалж байна…';
    after.textContent='Зураг ачаалж байна…';
    fit.disabled=true;
    if(!issue.evidence_revision){
      after.textContent='Зассан PDF илгээгүй.';
      if(issue.evidence_attachment){
        const file=issue.attachments.find(a=>a.id===issue.evidence_attachment);
        after.append(evidenceLink(issue.id,issue.evidence_attachment,file?.name||'Хавсралт татах'));
      }
    }
    const timeout=AbortSignal.any([signal,AbortSignal.timeout(15000)]);
    const [oldSheet,newSheet]=await Promise.allSettled([
      load(original,issue.revision_id,issue.page,timeout),
      ...(issue.evidence_revision?[load(corrected,issue.evidence_revision,issue.page,timeout)]:[])
    ]);
    if(signal.aborted)return false;
    const hasOld=oldSheet.status==='fulfilled',hasNew=newSheet?.status==='fulfilled';
    if(!hasOld)before.textContent='Эх хуудас ачаалагдсангүй.';
    if(newSheet&&!hasNew)after.textContent='Зассан PDF-ийн энэ хуудас ачаалагдсангүй.';
    if(hasOld||hasNew){
      const base=hasOld?original:corrected;
      const region=reviewRegion(issue.shape,{width:base.naturalWidth,height:base.naturalHeight});
      const draw=full=>{
        fit.setAttribute('aria-pressed',String(full));
        fit.textContent=full?'Засварын хэсэг':'Бүтэн хуудас';
        if(hasOld)showSheet(before,original,region,full);
        if(hasNew)showSheet(after,corrected,region,full);
      };
      control('Warning').hidden=!(hasOld&&hasNew&&Math.abs(
        original.naturalWidth*corrected.naturalHeight/(original.naturalHeight*corrected.naturalWidth)-1)>.01);
      fit.disabled=false;
      fit.onclick=()=>draw(fit.getAttribute('aria-pressed')!=='true');
      draw(false);
    }
    return hasOld&&(!newSheet||hasNew);
  }
  async function show(position){
    index=position;
    const signal=reset(),item=items[index];
    control('Progress').textContent=item?count(index+1)+' / '+count(items.length):'';
    if(!item){
      message.textContent=items.length?'Дарааллын төгсгөлд хүрлээ.':'Батлах засвар алга.';
      control('Done').hidden=false;
      return;
    }
    message.textContent='Засвар ачаалж байна…';
    try{
      const issue=await api('/issues/'+item.id,{signal:AbortSignal.any([signal,AbortSignal.timeout(15000)])});
      if(signal.aborted)return;
      control('Drawing').textContent=item.title+' · '+issue.page+'-р хуудас';
      control('Task').textContent=issue.instruction;
      control('Person').textContent=name(issue.assignee);
      control('Note').textContent=completionNote(issue)||(issue.evidence_revision?'Зассан PDF илгээсэн.':
        issue.evidence_attachment?'Хавсралт илгээсэн.':'Тайлбар байхгүй.');
      content.hidden=false;
      const pending=pendingReviews([issue],user()).length>0;
      message.textContent=pending?'':issue.status==='approved'?'Баталсан.':
        issue.status==='revision_requested'?'Дахин засуулахаар буцаасан.':'Энэ засвар батлах төлөвт байхгүй.';
      next.hidden=pending;
      const sheets=taskSheets(issue);
      const picker=document.createElement('select');
      picker.setAttribute('aria-label','Засварын хуудас');
      if(sheets.length>1){
        control('Drawing').textContent=item.title+' · '+sheets.length+' хуудас ';
        for(const sheet of sheets)picker.add(new Option(sheet.page+'-р хуудас · '+taskShapes(sheet.shape).length+' тэмдэглэгээ'));
        control('Drawing').append(picker);
      }
      async function selectSheet(){
        if(saving)return;
        picker.disabled=true;
        ready=false;
        submit.hidden=feedback.hidden;
        control('Warning').hidden=true;
        const loaded=await previews(sheets[picker.selectedIndex]??issue,signal);
        if(signal.aborted)return;
        picker.disabled=false;
        ready=loaded;
        retry.hidden=ready;
        if(pending){
          current=issue;
          request.hidden=false;
          submit.hidden=!ready&&feedback.hidden;
        }
      }
      picker.onchange=selectSheet;
      await selectSheet();
    }catch(error){
      if(signal.aborted)return;
      message.textContent=[403,404].includes(error.status)?'Засвар устсан эсвэл хандах эрхгүй байна.':'Засварыг ачаалж чадсангүй.';
      retry.hidden=next.hidden=false;
    }
  }
  async function start(){
    index=0;
    items=[];
    const signal=reset();
    control('Progress').textContent='';
    message.textContent='Дараалал ачаалж байна…';
    try{
      const rows=await refreshWork();
      if(signal.aborted)return;
      items=pendingReviews(rows,user());
      await show(0);
    }catch{
      if(signal.aborted)return;
      message.textContent='Дарааллыг ачаалж чадсангүй.';
      retry.hidden=false;
    }
  }
  control('Open').onclick=()=>{dialog.showModal();void start();};
  previous.onclick=()=>show(index-1);
  next.onclick=()=>show(index+1);
  retry.onclick=()=>items.length?show(index):start();
  request.onclick=()=>editReason(feedback.hidden);
  reason.oninput=()=>{message.textContent='';};
  submit.onclick=async()=>{
    if(!current||saving)return;
    const rework=!feedback.hidden;
    if(rework&&!reason.value.trim()){
      message.textContent='Дахин засуулах шалтгаанаа бичнэ үү.';
      reason.focus();
      return;
    }
    saving=true;
    const buttons=[...dialog.querySelectorAll('button:not(:disabled)')];
    for(const button of buttons)button.disabled=true;
    reason.disabled=true;
    message.textContent='Хадгалж байна…';
    try{
      const result=await change(current,rework?'revision_requested':'approved',rework?{reason:reason.value.trim()}:{});
      if(!result)throw Error();
    }catch(error){
      current=null;
      request.hidden=submit.hidden=feedback.hidden=true;
      retry.hidden=false;
      message.textContent=error.status===409?'Засвар өөрчлөгдсөн байна. Дахин ачаална уу.':
        'Шийдвэр хадгалагдсан эсэхийг дахин ачаалж шалгана уу.';
      return;
    }finally{
      saving=false;
      for(const button of buttons)button.disabled=false;
      reason.disabled=retry.disabled=false;
    }
    await show(index+1);
  };
  dialog.addEventListener('cancel',event=>{if(saving)event.preventDefault();});
  dialog.addEventListener('close',()=>{
    reset();
    items=[];
    void refreshWork().catch(()=>{});
  });
  return {update};
}
