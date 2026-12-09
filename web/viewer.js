const $=id=>document.getElementById(id);
const view=$('viewport'), stage=$('stage'), status=$('status'), select=$('page');
let manifest, page, zoom=1, frame=0, currentLevel=-1, generation=0;
const active=new Map();
const base=new URL('./assets/',location.href);
function clear(){generation++; active.clear();stage.replaceChildren();currentLevel=-1;}
function schedule(){if(!frame)frame=requestAnimationFrame(()=>{frame=0;draw();});}
function draw(){
 if(!page)return;
 const desired=zoom*Math.min(devicePixelRatio||1,2);
 const level=page.levels.find(l=>l.scale>=desired)||page.levels.at(-1);
 const low=page.levels[0];
 if(currentLevel!==level.id){clear();currentLevel=level.id;}
 stage.style.width=page.width*zoom+'px'; stage.style.height=page.height*zoom+'px';
 const t=manifest.tile_size, a=view.getBoundingClientRect(),b=stage.getBoundingClientRect();
 const left=Math.max(0,a.left-b.left),top=Math.max(0,a.top-b.top),right=Math.min(b.width,a.right-b.left),bottom=Math.min(b.height,a.bottom-b.top);
 const keep=new Set();let count=0;
 for(const l of low.id===level.id?[low]:[low,level]){
  const f=zoom/l.scale, size=t*f;
  for(let y=Math.max(0,Math.floor(top/size)-1);y<=Math.min(l.rows-1,Math.floor(bottom/size)+1);y++)for(let x=Math.max(0,Math.floor(left/size)-1);x<=Math.min(l.cols-1,Math.floor(right/size)+1);x++){
   const key=`${l.id}/${x}_${y}`;keep.add(key);count++;
   let img=active.get(key);
   if(!img){img=new Image();img.alt='';img.decoding='async';img.style.zIndex=String(l.id);img.style.visibility='hidden';const stamp=generation;img.onload=()=>{if(stamp===generation&&active.get(key)===img)img.style.visibility='visible';};img.onerror=()=>{if(stamp===generation&&active.get(key)===img){active.delete(key);img.remove();status.textContent='Tile failed; pan or zoom to retry';}};active.set(key,img);stage.append(img);img.src=new URL(`${page.page}/${key}.png`,base);}
   img.style.left=x*size+'px';img.style.top=y*size+'px';img.style.width=Math.min(t,l.width-x*t)*f+'px';img.style.height=Math.min(t,l.height-y*t)*f+'px';
  }
 }
 for(const [key,img] of active)if(!keep.has(key)){img.remove();active.delete(key);}
 status.textContent=`${Math.round(zoom*100)}% · ${count} active tiles`;
}
function setZoom(next,clientX,clientY){
 if(!page)return;const rect=stage.getBoundingClientRect(),v=view.getBoundingClientRect();
 const x=clientX??v.left+v.width/2,y=clientY??v.top+v.height/2;
 const px=(x-rect.left)/zoom,py=(y-rect.top)/zoom;
 zoom=Math.min(8,Math.max(.05,next));draw();const now=stage.getBoundingClientRect();view.scrollLeft+=now.left+px*zoom-x;view.scrollTop+=now.top+py*zoom-y;schedule();
}
function fit(){setZoom(Math.min((view.clientWidth-48)/page.width,(view.clientHeight-48)/page.height));view.scrollTo(0,0);schedule();}
function openPage(number){page=manifest.pages.find(p=>p.page===number);if(!page)return;clear();fit();}
view.addEventListener('scroll',schedule,{passive:true});window.addEventListener('resize',schedule);view.addEventListener('wheel',e=>{if(e.ctrlKey||e.metaKey){e.preventDefault();setZoom(zoom*Math.exp(-e.deltaY*.008),e.clientX,e.clientY)}},{passive:false});
$('minus').onclick=()=>setZoom(zoom/1.25);$('plus').onclick=()=>setZoom(zoom*1.25);$('fit').onclick=fit;select.onchange=()=>openPage(Number(select.value));
try{const res=await fetch(new URL('manifest.json',base));if(!res.ok)throw Error('Prepare assets first');manifest=await res.json();if(manifest.version!==1||!manifest.pages.length)throw Error('Invalid manifest');for(const p of manifest.pages)select.add(new Option(`${p.page} / ${manifest.total_pages}`,p.page));for(const id of ['page','minus','plus','fit'])$(id).disabled=false;openPage(manifest.pages[0].page);}catch(e){status.textContent=e.message;}
