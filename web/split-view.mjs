import {dimensions} from './geometry.mjs';
import {createSheetTurn} from './sheet-turn.mjs';

// The primary workspace remains the only editor, live session and draft owner.
export function createSplitView({$,options,current,prepareLayout,list,read,load,detail,progress,rotationFor}){
 const toggle=$('splitView'),pane=$('referencePane'),view=$('referenceViewport'),frame=$('referenceFrame');
 const file=$('referenceDocument'),revision=$('referenceRevision'),sheet=$('referencePage');
 const previous=$('referencePrevious'),next=$('referenceNext'),retry=$('referenceRetry');
 const plus=$('referencePlus'),minus=$('referenceMinus'),fit=$('referenceFit');
 const left=$('referenceRotateLeft'),right=$('referenceRotateRight');
 const paper=document.createElement('div');
 paper.className='reference-sheet';
 const sheetTurn=createSheetTurn(frame);
 const turns=new Map();
 let rotation=0;
 let primary,stored,request,image,scale=1,drag,detailTimer,detailState,needsDetail,restoreLayout;

 function reset(){
  sheetTurn.stop();
  request?.abort();
  clearTimeout(detailTimer);
  detailState=null;
  progress.reset();
  image=drag=null;
  paper.replaceChildren();
  frame.replaceChildren();
  frame.hidden=true;
  plus.disabled=minus.disabled=fit.disabled=left.disabled=right.disabled=true;
 }
 function notice(message,again){
  $('referenceNotice').hidden=!message;
  $('referenceStatus').textContent=message;
  retry.hidden=!again;
  retry.onclick=again??null;
  view.setAttribute('aria-busy',String(!!message&&!again));
 }
 function close(){
  if(pane.hidden)return;
  reset();
  turns.clear();
  notice('');
  pane.hidden=true;
  toggle.setAttribute('aria-pressed','false');
  restoreLayout();
  restoreLayout=null;
  primary=stored=null;
 }
 function open(){
  primary=current();
  if(!primary)return;
  options(file,primary.documents,primary.doc.id);
  pane.hidden=false;
  toggle.setAttribute('aria-pressed','true');
  restoreLayout=prepareLayout();
  file.focus({preventScroll:true});
  selectDocument();
 }
 toggle.onclick=()=>pane.hidden?open():close();
 $('closeSplit').onclick=()=>{close();toggle.focus({preventScroll:true});};

 // Each selection owns its pending work, including preparation, decode and optional detail.
 async function run(work){
  reset();
  const {signal}=request=new AbortController();
  notice('Loading reference…');
  try{await work(signal);}
  catch(error){
   if(signal.aborted)return;
   const message=error.name==='EncodingError'?'Reference image unavailable':
    error.name==='TimeoutError'?'Reference timed out':error.message;
   notice(message,()=>run(work));
  }
 }
 function clearSheets(){
  stored=null;
  sheet.replaceChildren();
  sheet.disabled=previous.disabled=next.disabled=true;
 }
 function selectDocument(){
  clearSheets();
  revision.replaceChildren();
  revision.disabled=true;
  file.title=file.selectedOptions[0].text;
  const id=file.value,same=id===primary.doc.id;
  run(async signal=>{
   const items=same?primary.revisions:await list(id,signal);
   signal.throwIfAborted();
   if(!items.length)throw Error('No accessible revisions');
   options(revision,items.map((r,i)=>[r.id,'V'+(r.pdf_version??items.length-i)]),same?primary.rev:items[0].id);
   revision.disabled=items.length===1;
   selectRevision();
  });
 }
 function selectRevision(){
  clearSheets();
  const id=revision.value;
  run(async signal=>{
   const source=id===primary.rev?primary.manifest:await read(id,signal,(total,count)=>{
    if(!signal.aborted)notice(count+' of '+total+' sheets ready');
   });
   signal.throwIfAborted();
   const numbers=source.pages?.map(p=>p.page)??Array.from({length:source.total_pages},(_,i)=>i+1);
   if(!numbers.length)throw Error('No sheets available');
   stored=source;
   const index=numbers.indexOf(current().number);
   const start=id===primary.rev&&index>=0?numbers[index+1]??numbers[index-1]:numbers[0];
   options(sheet,numbers.map(n=>[n,n+' / '+numbers.length]),start??numbers[0]);
   sheet.disabled=false;
   selectSheet();
  });
 }
 function selectSheet(){
  previous.disabled=sheet.selectedIndex<=0;
  next.disabled=sheet.selectedIndex>=sheet.length-1;
  const id=revision.value,n=Number(sheet.value);
  run(async signal=>{
   const preview=new Image();
   preview.alt=file.title+' · '+revision.selectedOptions[0].text+' · Sheet '+n;
   await load(preview,id,n,signal);
   signal.throwIfAborted();
   notice('');
   image=preview;
   rotation=turns.get(id+':'+n)??rotationFor(id,n);
   paper.replaceChildren(image);
   frame.replaceChildren(paper);
   frame.hidden=false;
   scale=1;
   fit.disabled=left.disabled=right.disabled=false;
   layout();
   view.scrollTo(0,0);
  });
 }
 file.onchange=selectDocument;
 revision.onchange=selectRevision;
 sheet.onchange=selectSheet;
 previous.onclick=()=>{sheet.selectedIndex--;selectSheet();};
 next.onclick=()=>{sheet.selectedIndex++;selectSheet();};

 function layout(){
  if(!image)return;
  const w=image.naturalWidth,h=image.naturalHeight;
  const [width,height]=dimensions(w,h,rotation);
  const ratio=Math.max(0,Math.min((view.clientWidth-32)/width,(view.clientHeight-32)/height))*scale;
  paper.style.width=width*ratio+'px';
  paper.style.height=height*ratio+'px';
  image.style.transform='translate(-50%,-50%) rotate('+rotation+'deg)';
  image.style.width=w*ratio+'px';
  image.style.height=h*ratio+'px';
  minus.disabled=scale<=0.5;
  plus.disabled=scale>=16;
  clearTimeout(detailTimer);
  needsDetail=detail&&scale>1&&Math.max(w,h)<2560&&ratio*devicePixelRatio>1.05;
  if(!needsDetail)progress.reset();
  else if(detailState!=='done'){
   progress.update(1,detailState?.fraction??0);
   if(!detailState)detailTimer=setTimeout(sharpen,250);
  }
 }
 async function sharpen(){
  const {signal}=request;
  const pending=detailState={fraction:0};
  const sharp=new Image();
  const report=fraction=>{
   if(signal.aborted||detailState!==pending||fraction<=pending.fraction)return;
   pending.fraction=fraction;
   if(needsDetail)progress.update(1,fraction);
  };
  try{
   if(!await detail(sharp,revision.value,Number(sheet.value),stored,signal,report)||signal.aborted)return;
   sharp.alt=image.alt;
   sharp.style.cssText=image.style.cssText;
   image.replaceWith(sharp);
   image=sharp;
  }catch{
   // The prepared image remains usable when a detail render exceeds its budget.
  }finally{
   if(!signal.aborted){
    detailState='done';
    if(needsDetail&&image===sharp)progress.update(1,1);
    else progress.reset();
   }
  }
 }
 function zoom(value,event){
  if(!image)return;
  sheetTurn.stop();
  const rect=view.getBoundingClientRect(),before=image.getBoundingClientRect();
  const x=event?.clientX??rect.left+view.clientWidth/2,y=event?.clientY??rect.top+view.clientHeight/2;
  scale=Math.max(.5,Math.min(16,value));
  layout();
  const after=image.getBoundingClientRect();
  if(before.width&&before.height)view.scrollBy(after.left+(x-before.left)*after.width/before.width-x,
   after.top+(y-before.top)*after.height/before.height-y);
 }
 new ResizeObserver(layout).observe(view);
 plus.onclick=()=>zoom(scale*1.4);
 minus.onclick=()=>zoom(scale/1.4);
 fit.onclick=()=>zoom(1);
 function rotate(degrees){
  if(!image)return;
  sheetTurn.run([{element:paper,degrees}],()=>{
   rotation=(rotation+degrees+360)%360;
   turns.set(revision.value+':'+sheet.value,rotation);
   scale=1;
   layout();
   view.scrollTo(0,0);
  });
 }
 left.onclick=()=>rotate(-90);
 right.onclick=()=>rotate(90);
 view.addEventListener('wheel',event=>{
  if(!event.ctrlKey&&!event.metaKey)return;
  event.preventDefault();
  zoom(scale*Math.exp(-event.deltaY*(event.deltaMode?0.1:0.008)),event);
 },{passive:false});
 view.onpointerdown=event=>{
  if(!image||!event.isPrimary||event.button!==0||event.pointerType==='touch')return;
  view.setPointerCapture(event.pointerId);
  drag={id:event.pointerId,x:view.scrollLeft+event.clientX,y:view.scrollTop+event.clientY};
 };
 view.onpointermove=event=>{
  if(drag?.id===event.pointerId)view.scrollTo(drag.x-event.clientX,drag.y-event.clientY);
 };
 view.onlostpointercapture=()=>{drag=null;};
 pane.addEventListener('keydown',event=>{
  event.stopPropagation();
  if(event.target.tagName==='SELECT'||event.ctrlKey||event.metaKey||event.altKey)return;
  const control={PageDown:next,PageUp:previous,'+':plus,'=':plus,'-':minus,'0':fit,'[':left,']':right,Escape:$('closeSplit')}[event.key];
  if(control){event.preventDefault();control.click();}
 });
 return {close};
}
