const encode=value=>btoa(String.fromCharCode(...new TextEncoder().encode(value)));
const active=['open','revision_requested','in_progress'];
const validId=value=>/^[a-f0-9]{32}$/.test(value);
export const sameTarget=(a,b)=>!!a&&a.model===b?.model&&a.view===b.view&&a.element===b.element;

export function encodeRows(items){
  const data=items.map(i=>[i.id,i.version,i.page,i.correction_number,i.status,Number(i.mine),Number(i.unlinked),
    encode(i.title),encode(i.instruction),i.revit?.model,i.revit?.view,i.revit?.element].join('|')).join('\n');
  if(items.length>5000||data.length>12*1024*1024-64)throw Error('Холболтын багтаамж хэтэрлээ. Дээд хязгаар 5000 засвар.');
  return data;
}

export function captureFile(base64){
  if(!base64||base64.length>11184812)throw Error('Зургийн хэмжээ хэтэрлээ.');
  const bytes=Uint8Array.from(atob(base64),c=>c.charCodeAt(0));
  const view=new DataView(bytes.buffer);
  if(bytes.length<33||view.getUint32(0)!==0x89504e47||view.getUint32(4)!==0x0d0a1a0a||
     view.getUint32(12)!==0x49484452||view.getUint32(16)*view.getUint32(20)>16000000)
    throw Error('PNG зургийг уншиж чадсангүй.');
  return new Blob([bytes],{type:'image/png'});
}

// Scope all desktop traffic to the explicitly paired tab, year and Review identity.
export function createSmartSync({$,api,user,hosted,notify,applyIssue,change,openPdf,goTo}){
  const dialog=$('syncDialog'),form=$('syncForm'),message=$('syncMessage'),photo=$('photoDialog');
  let current,connecting=false,preview,saving=false,follow=0;
  $('syncDownload').hidden=!hosted;
  function update(){
    for(const control of document.querySelectorAll('[data-smart-sync]')){
      control.textContent=current?'Smart Sync · '+current.year:'Revit Smart Sync';
      control.dataset.connected=String(!!current);
    }
    form.hidden=!!current;
    $('syncStop').hidden=$('syncActive').hidden=!current;
  }
  function show(){
    update();
    dialog.showModal();
    if(!current)$('syncPin').focus();
  }
  document.querySelector('[data-smart-sync]').onclick=show;
  function button(){
    const node=document.createElement('button');
    node.type='button';
    node.dataset.smartSync='';
    node.dataset.connected=String(!!current);
    node.textContent=current?'Smart Sync · '+current.year:'Revit Smart Sync';
    node.onclick=show;
    return node;
  }
  async function send(session,verb,extra=''){
    const response=await fetch('http://127.0.0.1:'+session.port+'/mgl-review/',{
      method:'POST',body:verb+'|'+session.key+extra,headers:{'X-MGL-Revit':'2'},
      cache:'no-store',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',
      signal:AbortSignal.timeout(9000),keepalive:verb==='end'
    });
    if(response.status===403)throw Error('Smart Sync нэмэлтийг шинэчилж Revit-ээ дахин нээнэ үү.');
    if(!response.ok)throw Error('Revit хүсэлтийг хүлээж авсангүй.');
    return response.text();
  }
  function stop(reason=''){
    const old=current;
    current=null;
    ++follow;
    if(old){
      clearTimeout(old.timer);
      old.abort.abort();
      void send(old,'end').catch(()=>{});
    }
    if(photo.open)photo.close();
    message.textContent=reason;
    update();
    if(reason)notify(reason);
  }
  $('syncStop').onclick=()=>stop();
  window.addEventListener('pagehide',()=>stop());
  async function refresh(s){
    let cursor='',items=[];
    do{
      const data=await api('/revit/corrections?after='+cursor,{signal:AbortSignal.any([s.abort.signal,AbortSignal.timeout(15000)])});
      if(data.actor!==s.user||data.actor!==user().id)throw Error('Нэвтрэх эрх өөрчлөгдлөө.');
      items.push(...data.items);
      cursor=data.next;
      if(items.length>5000)throw Error('Smart Sync нэг удаад 5000 засвар харуулна.');
    }while(cursor);
    if(current!==s)return;
    const data=encodeRows(items);
    const answer=data===s.data?await send(s,'renew'):await send(s,'sync','\n'+data);
    if(answer!=='synced')throw Error('Revit холболт дууссан. Дахин холбоно уу.');
    if(current!==s)return;
    s.data=data;
    s.items=new Map(items.map(item=>[item.id,item]));
    s.next=Date.now()+25000;
    message.textContent='Revit '+s.year+' · '+items.length+' засвар холбогдлоо.';
  }
  form.onsubmit=async event=>{
    event.preventDefault();
    if(connecting||current)return;
    connecting=true;
    const year=Number($('syncYear').value);
    if(![2021,2024,2027].includes(year)){connecting=false;return;}
    const s={port:47800+year%100,year,user:user().id,key:crypto.randomUUID().replaceAll('-',''),abort:new AbortController()};
    const pin=$('syncPin').value;
    $('syncPin').value='';
    message.textContent='Холбож байна…';
    try{
      const answer=await send(s,'pair','|'+pin);
      if(answer!=='paired')throw Error(answer==='denied'?'Revit цонхон дахь кодоо шалгана уу.':'Revit дотор Smart Sync цонхыг нээнэ үү.');
      if(!dialog.open){void send(s,'end').catch(()=>{});return;}
      current=s;
      await refresh(s);
      if(current!==s)return;
      update();
      void poll(s);
    }catch(error){
      stop(error instanceof TypeError?'Revit болон Smart Sync нэмэлтийг нээгээд хөтчийн дотоод сүлжээний зөвшөөрлийг шалгана уу.':error.message);
    }finally{connecting=false;}
  };
  async function poll(s){
    try{
      if(Date.now()>=s.next)await refresh(s);
      if(current!==s)return;
      if(!photo.open&&!dialog.open&&!saving){
        const answer=await send(s,'poll');
        if(current!==s)return;
        if(answer==='expired')throw Error('Revit холболт дууссан. Дахин холбоно уу.');
        if(answer!=='idle'){
          try{await receive(s,answer);}
          catch(error){notify(error.message);}
        }
      }
    }catch(error){
      if(current===s)stop('Smart Sync саллаа. '+error.message);
      return;
    }
    if(current===s)s.timer=setTimeout(()=>poll(s),3000);
  }
  async function receive(s,answer){
    const [verb,id,version,base64]=answer.split('|',4);
    if(!validId(id)||!s.items.has(id))throw Error('Жагсаалтаа шинэчлээд дахин оролдоно уу.');
    const issue=await verifiedIssue(s,id);
    if(current!==s)return;
    if(verb==='pdf')return openPdf(issue);
    const row=s.items.get(id);
    if(verb!=='photo'||!row.mine||Number(version)!==issue.version||!sameTarget(row.revit,issue.revit)||
      issue.assignee!==s.user||!active.includes(issue.status))throw Error('Засвар өөрчлөгдсөн байна. Зургаа дахин авна уу.');
    const blob=captureFile(base64),url=URL.createObjectURL(blob);
    try{
      $('photoPreview').src=url;
      await $('photoPreview').decode();
      if(current!==s)return;
      preview={s,issue,blob,url};
      $('photoIssue').textContent='#'+issue.correction_number+' · '+row.title+' · '+issue.instruction;
      $('photoNote').value='';
      $('photoMessage').textContent='Хавсаргасан зураг тухайн PDF-ийн гишүүдэд харагдана.';
      $('photoAttach').disabled=$('photoSubmit').disabled=false;
      photo.showModal();
    }finally{if(preview?.url!==url)URL.revokeObjectURL(url);}
  }
  async function verifiedIssue(s,id){
    const signal=AbortSignal.any([s.abort.signal,AbortSignal.timeout(15000)]);
    const [actor,issue]=await Promise.all([api('/me',{signal}),api('/issues/'+id,{signal})]);
    if(actor.id!==s.user){stop('Нэвтрэх эрх өөрчлөгдлөө.');throw Error('Smart Sync саллаа.');}
    return issue;
  }
  photo.oncancel=e=>{if(saving)e.preventDefault();};
  photo.onclose=()=>{
    if(preview)URL.revokeObjectURL(preview.url);
    preview=null;
    $('photoPreview').removeAttribute('src');
    $('photoNote').value=$('photoIssue').textContent='';
  };
  async function save(submit){
    if(saving||!preview)return;
    const entry=preview,{issue,s}=entry,note=$('photoNote').value.trim();
    const feedback=$('photoMessage');
    if(submit&&!note){feedback.textContent='Хийсэн өөрчлөлтөө бичнэ үү.';$('photoNote').focus();return;}
    saving=true;
    for(const b of photo.querySelectorAll('button'))b.disabled=true;
    try{
      const path='/issues/'+issue.id;
      const fresh=await verifiedIssue(s,issue.id);
      if(preview!==entry||s!==current||fresh.assignee!==s.user||fresh.version!==issue.version||!sameTarget(fresh.revit,issue.revit))
        throw Error('Засвар шинэчлэгдсэн байна. Дахин шалгана уу.');
      if(!entry.attachment){
        const file=await api(path+'/attachments?name=Revit-'+issue.correction_number+'-v'+issue.version+'.png',{method:'POST',body:entry.blob});
        entry.attachment=file.id;
      }
      if(current!==s||preview!==entry)return;
      if(submit){
        if(!await change(issue,'pending_approval',{note,attachment:entry.attachment}))throw Error('Түр хүлээгээд дахин оролдоно уу.');
      }else applyIssue(await api(path));
      s.next=0;
      photo.close();
      notify(submit?'Зурагтай засварыг хяналтад илгээлээ.':'Зургийг хавсаргалаа.');
    }catch(error){
      if(entry===preview)feedback.textContent=(entry.attachment?'Зураг хавсаргасан. ':'')+error.message;
    }finally{
      saving=false;
      for(const b of photo.querySelectorAll('button'))b.disabled=false;
    }
  }
  $('photoAttach').onclick=()=>save(false);
  $('photoSubmit').onclick=()=>save(true);
  function opened(issue,stillHere){
    const token=++follow,s=current;
    if(!s||!issue.revit||!$('syncAuto').checked)return;
    const valid=()=>token===follow&&current===s&&stillHere()&&$('syncAuto').checked;
    const report=(text,warning)=>{
      if(!valid())return;
      const status=$('detail').querySelector('.revit-status');
      if(status){status.textContent=text;status.dataset.warning=String(warning);}
    };
    report('Revit-д нээж байна…',false);
    goTo(issue,s.port,valid).then(text=>report(text,false),error=>report(error.message,true));
  }
  return {button,opened,stop,changed(){if(current)current.next=0;}};
}
