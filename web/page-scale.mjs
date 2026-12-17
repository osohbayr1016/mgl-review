// A dimension captures millimetres per page coordinate. Zoom and viewer turns
// are already removed when the pointer is mapped to the sheet.
export const mm={mm:1,cm:10,m:1000,in:25.4,ft:304.8};
export const pointMM=25.4/72;
export const ratios=[1,2,5,10,20,25,30,40,50,75,100,125,150,200,250,300,400,500,1000,2000,5000,10000];
export const validFactor=value=>Number.isFinite(value)&&value>0&&value<=1e12;
export function scaleFields(input){
  if(typeof input==='number')input={scale:input};
  const {scale,scaleY,unit='mm',precision=1}=input??{};
  if(!validFactor(scale)||scaleY!==undefined&&!validFactor(scaleY))throw Error('Enter a valid scale.');
  if(typeof unit!=='string'||!Object.hasOwn(mm,unit)||!Number.isInteger(precision)||precision<0||precision>6)
    throw Error('Choose units and precision.');
  return {scale,...(scaleY===undefined?{}:{scaleY}),unit,precision};
}
export function lengthMM(text,unit){
  const parts=/^\s*(?:(\d+)\s+)?(\d*\.?\d+)(?:\s*\/\s*(\d+))?\s*$/.exec(text);
  if(!parts||parts[1]&&!parts[3])throw Error('Enter a positive length or fraction.');
  const value=(Number(parts[1]||0)+Number(parts[2])/Number(parts[3]??1))*mm[unit];
  if(!Number.isFinite(value)||value<=0)throw Error('Lengths must be greater than zero.');
  return value;
}
export function scaleLabel({scale,scaleY}){
  const ratio=f=>f>=pointMM?'1:'+Number((f/pointMM).toPrecision(7)):Number((pointMM/f).toPrecision(7))+':1';
  return scaleY===undefined?ratio(scale):'X '+ratio(scale)+' · Y '+ratio(scaleY);
}
export function distanceText(dx,dy,settings){
  const {scale,scaleY=scale,unit='mm',precision=1,angle=0,flip=false}=settings;
  if(!scale)return Math.hypot(dx,dy).toFixed(1)+' PDF pt (uncalibrated)';
  const t=angle*Math.PI/180,c=Math.cos(t),s=Math.sin(t);
  if(flip)dx=-dx;
  const length=Math.hypot((dx*c-dy*s)*scale,(dx*s+dy*c)*scaleY);
  return (length/mm[unit]).toFixed(precision)+' '+unit;
}

export function parseSheets(text,pages){
  const result=new Set();
  for(const token of text.split(',')){
    const match=/^\s*(\d+)(?:\s*[-–]\s*(\d+))?\s*$/.exec(token);
    if(!match)throw Error('Use sheet numbers and ranges, for example 1-3, 5.');
    const first=Number(match[1]),last=Number(match[2]??first);
    if(first<1||last<first||last>pages.length)throw Error('Choose sheets from 1 to '+pages.length+'.');
    for(let i=first;i<=last;i++)result.add(i);
  }
  return [...result];
}

export function snappedPoint(start,end,{width,height}){
  const dx=(end.x-start.x)*width,dy=(end.y-start.y)*height;
  const angle=Math.round(Math.atan2(dy,dx)*4/Math.PI)*Math.PI/4;
  const axis=n=>Math.abs(n)<1e-12?0:n;
  const x=axis(Math.cos(angle))/width,y=axis(Math.sin(angle))/height;
  const edge=(at,d)=>d>0?(1-at)/d:d<0?-at/d:Infinity;
  // Project onto the chosen axis. Keeping the diagonal length moves the
  // endpoint past the cursor even on a horizontal or vertical dimension.
  const len=Math.min(dx*x*width+dy*y*height,edge(start.x,x),edge(start.y,y));
  const clamp=n=>Math.max(0,Math.min(1,n));
  return {x:clamp(start.x+len*x),y:clamp(start.y+len*y)};
}

export function nearestTick(p,refs,{width,height},radius){
  let best=radius,point;
  for(const ref of refs)for(const q of [ref.a,ref.b]){
    const distance=Math.hypot((p.x-q.x)*width,(p.y-q.y)*height);
    if(distance<best){best=distance;point=q;}
  }
  return point;
}

// A printed number is only a calibration suggestion. Never substitute it
// for a measured distance, or infer a scale from a nearby unrelated label.
export function tickReference(start,end,refs,page,radius){
  const a=nearestTick(start,refs,page,radius),b=nearestTick(end,refs,page,radius);
  if(!a||!b||a===b)return;
  const same=(p,q)=>p.x===q.x&&p.y===q.y;
  const matches=refs.filter(r=>same(r.a,a)&&same(r.b,b)||same(r.a,b)&&same(r.b,a));
  if(matches.length===1)return matches[0];
}

export function viewport(a,b,name,settings){
  const left=Math.min(a.x,b.x),right=Math.max(a.x,b.x),top=Math.min(a.y,b.y),bottom=Math.max(a.y,b.y);
  if(!(left>=0&&top>=0&&right<=1&&bottom<=1&&left<right&&top<bottom))throw Error('Draw a rectangle with two opposite corners.');
  if(typeof name!=='string'||!name.trim()||name.length>48)throw Error('Enter a viewport name.');
  return {left,right,top,bottom,name:name.trim(),...scaleFields(settings)};
}
export function forSegment(sheet,a,b){
  if(!sheet)return;
  const area=p=>sheet.areas?.find(r=>p.x>=r.left&&p.x<=r.right&&p.y>=r.top&&p.y<=r.bottom);
  const first=area(a);
  if(first!==area(b))throw Error('Keep both endpoints in the same scale area.');
  return first??sheet;
}
export function dimensionFields(sheet,a,b,userUnit=1){
  const s=scaleFields(forSegment(sheet,a,b));
  s.scale*=userUnit;
  if(s.scaleY!==undefined)s.scaleY*=userUnit;
  return scaleFields(s);
}
export function withViewport(sheet,area,index=-1){
  const areas=[...(sheet.areas??[])];
  if(areas.some((r,i)=>i!==index&&area.left<=r.right&&area.right>=r.left&&area.top<=r.bottom&&area.bottom>=r.top))
    throw Error('Viewports cannot overlap. Draw another rectangle.');
  if(index===-1&&areas.length>=32)throw Error('This sheet already has 32 viewports.');
  areas[index===-1?areas.length:index]=area;
  return {...sheet,areas};
}

function readSheet(data){
  if(!data)return;
  const result=scaleFields(data);
  if(Array.isArray(data.areas))result.areas=[];
  for(const r of data.areas??[]){
    const area=viewport({x:r.left,y:r.top},{x:r.right,y:r.bottom},r.name,r);
    Object.assign(result,withViewport(result,area));
  }
  return result;
}

// Batch page changes in one write. Null explicitly overrides a legacy scale.
export function scaleStore(user,revision,storage=()=>localStorage){
  const key='mgl-review:page-scales:'+user+':'+revision,presetKey='mgl-review:scale-presets:'+user;
  const read=k=>{try{return JSON.parse(storage().getItem(k));}catch{return null;}};
  const write=(k,v)=>{try{storage().setItem(k,JSON.stringify(v));return true;}catch{return false;}};
  const loadPages=()=>{
    const data=read(key);
    return data&&typeof data==='object'&&!Array.isArray(data)?data:{};
  };
  let pages=loadPages(),temporary=false;
  const presets=[];
  const list=read(presetKey);
  if(Array.isArray(list))for(const p of list.slice(0,40)){
    try{presets.push(scaleFields(p));}catch{}
  }
  const cache=new Map();
  return {
    get(n){
      if(!cache.has(n)){
        const data=Object.hasOwn(pages,n)?pages[n]:read('mgl-review:scale:'+user+':'+revision+':'+n);
        try{cache.set(n,readSheet(data));}catch{cache.set(n,undefined);}
      }
      return cache.get(n);
    },
    save(numbers,settings){
      // Another tab may have changed unrelated sheets since this one opened.
      if(!temporary){pages=loadPages();cache.clear();}
      for(const n of numbers){
        const next=settings?{...scaleFields(settings),areas:settings.areas??this.get(n)?.areas??[]}:null;
        pages[n]=next;
        cache.set(n,next);
      }
      temporary=!write(key,pages);
      return !temporary;
    },
    presets,
    savePresets(){return write(presetKey,presets);}
  };
}
