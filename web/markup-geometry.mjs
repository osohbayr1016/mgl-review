import {boxes, single, flexible, limits, paths} from './markup-model.mjs';

const fail=message=>{throw Error(message);};
const requireThat=(condition,message)=>{if(!condition)fail(message);};

const add=(a,b)=>({x:a.x+b.x,y:a.y+b.y});
const sub=(a,b)=>({x:a.x-b.x,y:a.y-b.y});
const times=(a,s)=>({x:a.x*s,y:a.y*s});
const length=p=>Math.hypot(p.x,p.y);
const cross=(a,b)=>a.x*b.y-a.y*b.x;
const mid=(a,b)=>times(add(a,b),.5);
const snap=n=>Math.round(n*1e8)/1e8;
export const toPage=(p,page)=>({x:p.x*page.width,y:p.y*page.height});
export function unitPoint(p,page){
  const x=snap(p.x/page.width),y=snap(p.y/page.height);
  requireThat(x>=0&&x<=1&&y>=0&&y<=1,'The result would leave the sheet');
  return {x,y};
}
export function bounds(points){
  let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity;
  for(const {x,y} of points){
    left=Math.min(left,x);top=Math.min(top,y);right=Math.max(right,x);bottom=Math.max(bottom,y);
  }
  return {left,top,right,bottom,width:right-left,height:bottom-top,x:(left+right)/2,y:(top+bottom)/2};
}
function turn(p,angle,flip=false){
  const t=angle*Math.PI/180,c=Math.cos(t),s=Math.sin(t),x=flip?-p.x:p.x;
  return {x:x*c-p.y*s,y:x*s+p.y*c};
}
export function world(shape,page,outline=false){
  let pts=shape.points.map(p=>toPage(p,page));
  const b=bounds(pts);
  if(outline&&boxes.has(shape.kind)){
    const {left:l,top:t,right:r,bottom:d}=b;
    if(shape.kind==='ellipse')pts=Array.from({length:96},(_,i)=>({
      x:b.x+b.width/2*Math.cos(i*Math.PI/48),y:b.y+b.height/2*Math.sin(i*Math.PI/48)}));
    else if(shape.kind==='triangle')pts=[{x:b.x,y:t},{x:r,y:d},{x:l,y:d}];
    else pts=[{x:l,y:t},{x:r,y:t},{x:r,y:d},{x:l,y:d}];
  }
  if(!shape.angle&&!shape.flip)return pts;
  return pts.map(p=>add(b,turn(sub(p,b),shape.angle||0,shape.flip)));
}
export function envelope(items,page){
  return bounds(items.flatMap(i=>world(i.shape,page,true)));
}
function withPoints(shape,pts,page){
  requireThat(pts.length<=2048,'Too many control points');
  return {...shape,points:pts.map(p=>unitPoint(p,page))};
}
export function move(shape,delta,page){
  return withPoints(shape,shape.points.map(p=>add(toPage(p,page),delta)),page);
}
export function dragItems(items,delta,page){
  const b=bounds(items.flatMap(i=>[...world(i.shape,page,true),...i.shape.points.map(p=>toPage(p,page))]));
  const dx=Math.max(-b.left,Math.min(page.width-b.right,delta.x));
  const dy=Math.max(-b.top,Math.min(page.height-b.bottom,delta.y));
  return items.map(i=>({...i,shape:move(i.shape,{x:dx,y:dy},page)}));
}
function transform(shape,origin,angle,flip,page){
  const local=shape.points.map(p=>toPage(p,page));
  const transformPoint=p=>add(origin,turn(sub(p,origin),angle,flip));
  if(!boxes.has(shape.kind)&&!single.has(shape.kind)&&shape.kind!=='cloudCallout'){
    const result=withPoints(shape,world(shape,page).map(transformPoint),page);
    delete result.angle;delete result.flip;
    return result;
  }
  const center=bounds(local);
  const result=move(shape,sub(transformPoint(center),center),page);
  result.angle=(angle+(flip?-1:1)*(shape.angle||0))%360;
  result.flip=!!shape.flip!==flip;
  for(const p of world(result,page,true))unitPoint(p,page);
  return result;
}
export function moveVertex(shape,index,target,page){
  const pts=world(shape,page);
  pts[index]=target;
  if(!shape.angle&&!shape.flip)return withPoints(shape,pts,page);
  // Rebase the local pivot after dragging a transformed corner.
  const inv=p=>turn(turn(p,-(shape.angle||0)),0,shape.flip);
  const local=pts.map(inv),center=bounds(local);
  return withPoints(shape,local.map(p=>add(sub(p,center),turn(center,shape.angle||0,shape.flip))),page);
}
function ringRanges(shape){
  let start=0;
  return (shape.rings??[shape.points.length]).map(n=>{
    const range={start,end:start+Math.abs(n),hole:n<0};
    start=range.end;
    return range;
  });
}
export function vertexChange(shape,index,insert,page){
  if(insert&&['line','arrow','centerline'].includes(shape.kind))shape={...shape,kind:'polyline'};
  requireThat(flexible.has(shape.kind),'Select a polygon, spline or open path');
  const pts=world(shape,page);
  const rings=ringRanges(shape),r=rings.findIndex(({start,end})=>index>=start&&index<end);
  requireThat(r>=0,'Select a control point');
  const {start,end}=rings[r];
  const result={...shape};
  if(insert){
    if(index===end-1&&shape.kind!=='polygon')index--;
    const next=index===end-1?start:index+1;
    pts.splice(index+1,0,mid(pts[index],pts[next]));
    if(shape.pressure)result.pressure=shape.pressure.toSpliced(index+1,0,(shape.pressure[index]+shape.pressure[next])/2);
  }else{
    requireThat(end-start>limits(shape.kind)[0],'This shape needs its remaining points');
    pts.splice(index,1);
    if(shape.pressure)result.pressure=shape.pressure.toSpliced(index,1);
  }
  if(shape.rings)result.rings=shape.rings.map((n,i)=>i===r?n+Math.sign(n)*(insert?1:-1):n);
  return withPoints(result,pts,page);
}
export function convert(shape,kind,page,scale){
  if(shape.kind===kind)return shape;
  const pts=world(shape,page,true),b=bounds(pts);
  const result={kind};
  let points;
  if(single.has(kind))points=[pts[0]];
  else if(boxes.has(kind)){
    requireThat(b.width>0&&b.height>0,'Select a shape with width and height');
    points=[{x:b.left,y:b.top},{x:b.right,y:b.bottom}];
  }else if(flexible.has(kind)){
    points=pts;
    if(['symbol','polyline','pen','brush','marker','pencil'].includes(kind)&&(boxes.has(shape.kind)||shape.kind==='polygon'))points=[...pts,pts[0]];
    if(kind==='brush')result.pressure=points.map(()=>.5);
  }else points=boxes.has(shape.kind)?[pts[0],pts[Math.floor(pts.length/2)]]:[pts[0],pts.at(-1)];
  requireThat(pts.length>=limits(kind)[0]&&points.length>=limits(kind)[0],'Select more points for this conversion');
  if(kind==='dimension'&&scale){
    if(typeof scale==='function')Object.assign(result,scale(points.map(p=>unitPoint(p,page))));
    else result.scale=scale;
  }
  if(shape.label)result.label=shape.label;
  if(shape.note)result.note=shape.note;
  return withPoints(result,points,page);
}
function intersection(a,b,c,d){
  const u=sub(b,a),v=sub(d,c),den=cross(u,v);
  if(Math.abs(den)<1e-9)return null;
  const t=cross(sub(c,a),v)/den,s=cross(sub(c,a),u)/den;
  return {t,s,point:add(a,times(u,t))};
}
function trimExtend(first,second,extend,index,page){
  requireThat(paths.has(first.kind)&&first.points.length===2,'Select a straight line first, then a cutting edge');
  const [a,b]=world(first,page),edge=world(second,page,true);
  const hits=[];
  for(const {start,end} of second.kind==='polygon'?ringRanges(second):[{start:0,end:edge.length}]){
    const closed=boxes.has(second.kind)||second.kind==='polygon';
    requireThat(closed||paths.has(second.kind),'Choose a line, polyline or closed boundary');
    for(let i=start;i<end-(closed?0:1);i++){
      const hit=intersection(a,b,edge[i],edge[i+1===end?start:i+1]);
      if(!hit||hit.s<0||hit.s>1)continue;
      if(extend?hit.t<0||hit.t>1:hit.t>0&&hit.t<1)hits.push(hit);
    }
  }
  const distance=t=>index==null?Math.min(Math.abs(t),Math.abs(1-t)):Math.abs(index-t);
  const hit=hits.filter(h=>!extend||index==null||(h.t<0?0:1)===index).sort((a,b)=>distance(a.t)-distance(b.t))[0];
  requireThat(hit,extend?'No boundary beyond this line':'No crossing on this line');
  const pts=[a,b];
  pts[index??(hit.t<.5?0:1)]=hit.point;
  return withPoints(first,pts,page);
}
function offsetPath(shape,distance,page){
  requireThat(Number.isFinite(distance)&&distance!==0,'Enter a non-zero offset in PDF points');
  if(['rect','ellipse','cloud'].includes(shape.kind)){
    const b=bounds(shape.points.map(p=>toPage(p,page)));
    requireThat(Math.min(b.width,b.height)+2*distance>0,'Offset collapses the shape');
    return withPoints(shape,[{x:b.left-distance,y:b.top-distance},{x:b.right+distance,y:b.bottom+distance}],page);
  }
  const closed=shape.kind==='polygon';
  requireThat(paths.has(shape.kind)||closed,'Offset a path, rectangle, cloud or ellipse');
  const pts=world(shape,page),out=[];
  for(const {start,end,hole} of ringRanges(shape)){
    const ring=pts.slice(start,end),lines=[];
    const area=ring.reduce((v,p,i)=>v+cross(p,ring[(i+1)%ring.length]),0);
    const sign=closed?(area>0?-1:1)*(hole?-1:1):1;
    for(let i=0;i<ring.length-(closed?0:1);i++){
      const p=ring[i],q=ring[(i+1)%ring.length],v=sub(q,p);
      requireThat(length(v)>1e-7,'Remove duplicate points before offsetting');
      const normal=times({x:-v.y,y:v.x},sign*distance/length(v));
      lines.push([add(p,normal),add(q,normal)]);
    }
    if(!closed)out.push(lines[0][0]);
    for(let i=closed?0:1;i<lines.length;i++){
      const a=lines.at(i-1),b=lines[i];
      const hit=intersection(...a,...b);
      out.push(hit?.point??b[0]);
    }
    if(!closed)out.push(lines.at(-1)[1]);
  }
  return withPoints(shape,out,page);
}
function join(a,b,page){
  requireThat(paths.has(a.kind)&&paths.has(b.kind),'Choose two open paths');
  let best,dist=Infinity;
  for(const first of [world(a,page),world(a,page).reverse()]){
    for(const second of [world(b,page),world(b,page).reverse()]){
      const d=length(sub(first.at(-1),second[0]));
      if(d<dist){best=first.concat(second.slice(d<1e-6?1:0));dist=d;}
    }
  }
  return withPoints({kind:'polyline'},best,page);
}
async function booleanShape(shapes,command,page){
  const inputs=shapes.map(shape=>{
    requireThat(['rect','ellipse','triangle','polygon','highlight'].includes(shape.kind),'Select rectangles, ellipses, triangles or polygons');
    const pts=world(shape,page,true),polys=[];
    for(const {start,end,hole} of shape.kind==='polygon'?ringRanges(shape):[{start:0,end:pts.length}]){
      if(!hole)polys.push([]);
      polys.at(-1).push(pts.slice(start,end).map(p=>[snap(p.x),snap(p.y)]));
    }
    return polys;
  });
  requireThat(inputs.flat(2).reduce((n,ring)=>n+ring.length,0)<=4096,'Too many vertices for one operation');
  const {default:clip}=await import('./polygon-clip.mjs');
  const result=clip[{union:'union',subtract:'difference',intersect:'intersection'}[command]](...inputs);
  requireThat(result.length,'Empty result. The selected shapes have been kept.');
  const points=[],rings=[];
  for(const polygon of result)polygon.forEach((ring,i)=>{
    rings.push((ring.length-1)*(i?-1:1));
    for(const [x,y] of ring.slice(0,-1))points.push({x,y});
  });
  return withPoints({kind:'polygon',rings},points,page);
}
export function selectedIds(items,ids){
  const groups=new Set(items.filter(i=>ids.includes(i.id)&&i.group).map(i=>i.group));
  return [...new Set([...ids,...items.filter(i=>groups.has(i.group)).map(i=>i.id)])].filter(id=>items.some(i=>i.id===id));
}
export function duplicate(items){
  const groups=new Map();
  return items.map(i=>{
    requireThat(!i.shape.image||i.image,'Place the original image again to duplicate it');
    const copy={...i,id:crypto.randomUUID()};
    if(!copy.taskId)delete copy.editing;
    if(i.group){
      if(!groups.has(i.group))groups.set(i.group,crypto.randomUUID());
      copy.group=groups.get(i.group);
    }
    return copy;
  });
}
function aligned(items,command,page){
  const groups=new Map();
  for(const item of items){
    const key=item.group||item.id;
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(item);
  }
  const units=[...groups.values()].map(group=>({group,b:envelope(group,page)}));
  const horizontal=['left','right','x','spaceX'].includes(command);
  const axis=horizontal?'x':'y',all=envelope(items,page);
  const distribute=command.startsWith('space');
  requireThat(units.length>=(distribute?3:2),distribute?'Select at least three objects or groups':'Select at least two objects or groups');
  units.sort((a,b)=>a.b[axis]-b.b[axis]);
  const gap=(units.at(-1).b[axis]-units[0].b[axis])/(units.length-1);
  return units.flatMap(({group,b},index)=>{
    const delta=distribute?units[0].b[axis]+index*gap-b[axis]:all[command]-b[command];
    return group.map(i=>({...i,shape:move(i.shape,{x:0,y:0,[axis]:delta},page)}));
  });
}
export async function manipulate(items,ids,command,page,{value,index,scale}={}){
  const selected=ids.map(id=>items.find(i=>i.id===id)).filter(Boolean),first=selected[0];
  requireThat(first,'Select a draft first');
  const picked=i=>ids.includes(i.id);
  if(command==='similar')return {items,ids:selectedIds(items,items.filter(i=>i.shape.kind===first.shape.kind).map(i=>i.id))};
  requireThat(command==='unlock'||!selected.some(i=>i.shape.locked),'Unlock selected objects first');
  const shapes=selected.map(i=>i.shape),origin=envelope(selected,page);
  const result=(updates,remove=[],extra=[])=>({
    items:items.filter(i=>!remove.includes(i)).map(i=>updates.find(u=>u.id===i.id)??i).concat(extra),
    ids:[...updates,...extra].map(i=>i.id)
  });
  const singleShape=shape=>result([{...first,shape}]);
  const onlyOne=()=>requireThat(ids.length===1,'Select one ungrouped object');
  switch(command){
    case 'delete':return result([],selected);
    case 'group':case 'ungroup':{
      requireThat(ids.length>1||first.group,'Select at least two objects');
      const group=command==='group'?crypto.randomUUID():undefined;
      return result(selected.map(i=>({...i,group})));
    }
    case 'lock':case 'unlock':return result(selected.map(i=>({...i,shape:{...i.shape,locked:command==='lock'}})));
    case 'forward':case 'backward':{
      const list=items.slice(),forward=command==='forward';
      if(forward)list.reverse();
      for(let i=1;i<list.length;i++)if(picked(list[i])&&!picked(list[i-1]))[list[i],list[i-1]]=[list[i-1],list[i]];
      return {items:forward?list.reverse():list,ids};
    }
    case 'left':case 'right':case 'top':case 'bottom':case 'x':case 'y':case 'spaceX':case 'spaceY':
      return result(aligned(selected,command,page));
    case 'rotate':case 'flipX':case 'flipY':case 'mirror':{
      const angle=command==='rotate'?Number(value):command==='flipY'?180:0;
      requireThat(Number.isFinite(angle),'Enter a rotation angle');
      const targets=command==='mirror'?duplicate(selected):selected;
      const updates=targets.map(i=>({...i,shape:transform(i.shape,origin,angle,command!=='rotate',page)}));
      return command==='mirror'?{items:items.concat(updates),ids:updates.map(i=>i.id)}:result(updates);
    }
    case 'insert':case 'remove':
      onlyOne();return singleShape(vertexChange(first.shape,index??0,command==='insert',page));
    case 'convert':
      return result(selected.map(i=>({...i,shape:convert(i.shape,value,page,scale)})));
    case 'offset':{
      onlyOne();
      const [copy]=duplicate(selected);
      copy.shape=offsetPath(first.shape,Number(value),page);
      return {items:items.concat(copy),ids:[copy.id]};
    }
    case 'trim':case 'extend':
      requireThat(ids.length===2,'Select the line first and the cutting edge second');
      return singleShape(trimExtend(...shapes,command==='extend',index,page));
    case 'split':{
      onlyOne();requireThat(paths.has(first.shape.kind),'Select an open path');
      const pts=world(first.shape,page);
      let at=index;
      if(!at||at===pts.length-1){
        at=Math.floor(pts.length/2);
        pts.splice(at,0,mid(pts[at-1],pts[at]));
      }
      const kind=pts.length===3?'line':'polyline';
      const parts=[pts.slice(0,at+1),pts.slice(at)].map(part=>withPoints({kind},part,page));
      if(first.shape.note)parts[0].note=first.shape.note;
      return result([{...first,shape:parts[0]}],[],[{...duplicate([first])[0],shape:parts[1]}]);
    }
    case 'union':case 'subtract':case 'intersect':case 'join':{
      requireThat(command==='join'?ids.length===2:ids.length>=2,'Select compatible shapes in order');
      requireThat(!selected.slice(1).some(i=>i.editing),'Only the first object can edit a published correction');
      const shape=command==='join'?join(...shapes,page):await booleanShape(shapes,command,page);
      if(first.shape.note)shape.note=first.shape.note;
      return result([{...first,shape,group:undefined}],selected.slice(1));
    }
    default:fail('Unknown object command');
  }
}
