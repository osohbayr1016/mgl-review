// Layout and PDF coordinates always use the final quarter turn. Animate only
// the surface inside that layout, including its raster, marks and review frame.
const diagonal=box=>Math.hypot(box.width,box.height);

function snapshot(element,running){
 const box=element.getBoundingClientRect();
 const pose={x:box.left+box.width/2,y:box.top+box.height/2,width:box.width,height:box.height,size:diagonal(box),angle:0};
 if(running){
  // Repeated clicks start from the pixels currently on screen. A rotated
  // bounding box alone cannot tell us the current scale or direction.
  const matrix=new DOMMatrixReadOnly(getComputedStyle(element).transform);
  pose.size=running.size*Math.hypot(matrix.a,matrix.b);
  const progress=running.animation.effect.getComputedTiming().progress??1;
  pose.angle=running.angle*(1-progress);
 }
 return pose;
}

function keyframes(start,box,angle){
 const dx=start.x-box.left-box.width/2,dy=start.y-box.top-box.height/2;
 const ratio=start.size/diagonal(box);
 // Keep every corner inside the space between the old and new sheet bounds.
 // One uniform scale keeps the PDF and annotation geometry together.
 const steps=Math.max(1,Math.min(60,Math.ceil(Math.abs(angle)/5)));
 const frames=[];
 for(let i=0;i<=steps;i++){
  const t=1-i/steps,turn=angle*t,radians=turn*Math.PI/180;
  const c=Math.abs(Math.cos(radians)),s=Math.abs(Math.sin(radians));
  const w=box.width*c+box.height*s,h=box.width*s+box.height*c;
  const width=box.width+(start.width-box.width)*t,height=box.height+(start.height-box.height)*t;
  const scale=Math.min(1+(ratio-1)*t,width/w,height/h);
  frames.push({transform:`translate(${dx*t}px,${dy*t}px) rotate(${turn}deg) scale(${scale})`});
 }
 return frames;
}

export function createSheetTurn(frame){
 const running=new Map();
 const reduced=matchMedia('(prefers-reduced-motion: reduce)');
 function stop(){
  if(!running.size)return;
  for(const [element,{animation}] of running){
   animation.cancel();
   element.classList.remove('turning');
  }
  running.clear();
  frame.classList.remove('turning-sheets');
 }
 reduced.addEventListener('change',stop);
 for(const event of ['pointerdown','wheel'])frame.parentElement.addEventListener(event,stop,{capture:true,passive:true});

 function run(items,apply){
  if(reduced.matches||!frame.animate){stop();apply();return;}
  const poses=items.map(({element,degrees})=>{
   const start=snapshot(element,running.get(element));
   return {element,start,angle:start.angle-degrees};
  });
  stop();
  apply();
  // Batch layout reads before starting any compositor work.
  for(const pose of poses)pose.box=pose.element.getBoundingClientRect();
  for(const {element,start,angle,box} of poses){
   if(!start.size||!box.width||!box.height)continue;
   if(!angle&&Math.abs(start.size-diagonal(box))<.1&&
     Math.abs(start.x-box.left-box.width/2)<.1&&Math.abs(start.y-box.top-box.height/2)<.1)continue;
   frame.classList.add('turning-sheets');
   element.classList.add('turning');
   const animation=element.animate(keyframes(start,box,angle),{
    duration:Math.abs(angle)>100?380:300,easing:'cubic-bezier(.32,.08,.22,1)',id:'sheet-turn'
   });
   running.set(element,{animation,angle,size:diagonal(box)});
   animation.onfinish=()=>{
    if(running.get(element)?.animation!==animation)return;
    running.delete(element);
    element.classList.remove('turning');
    if(!running.size)frame.classList.remove('turning-sheets');
   };
  }
 }
 return {run,stop};
}
