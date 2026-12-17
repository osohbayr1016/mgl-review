import {bounds,toPage,world} from './markup-geometry.mjs';
import {names,single} from './markup-model.mjs';
import {distanceText} from './page-scale.mjs';
import {dimensions,forward,inverse} from './geometry.mjs';

function svg(tag,attrs={}){
  const element=document.createElementNS('http://www.w3.org/2000/svg',tag);
  for(const [key,value] of Object.entries(attrs))element.setAttribute(key,value);
  return element;
}
const xy=p=>p.x+','+p.y;
const path=points=>'M'+points.map(xy).join(' L');
const mid=(a,b)=>({x:(a.x+b.x)/2,y:(a.y+b.y)/2});
function heads(a,b,size=11){
  const angle=Math.atan2(b.y-a.y,b.x-a.x);
  const tip=t=>({x:b.x-size*Math.cos(angle+t),y:b.y-size*Math.sin(angle+t)});
  return path([tip(-.48),b,tip(.48)]);
}
function cloud(b){
  const {left:l,right:r,top:t,bottom:d}=b;
  const corners=[{x:l,y:t},{x:r,y:t},{x:r,y:d},{x:l,y:d},{x:l,y:t}];
  let result='M'+xy(corners[0]);
  for(let i=1;i<corners.length;i++){
    const a=corners[i-1],z=corners[i],n=Math.min(300,Math.max(1,Math.ceil(Math.hypot(z.x-a.x,z.y-a.y)/18)));
    const dx=(z.x-a.x)/n,dy=(z.y-a.y)/n;
    for(let k=0;k<n;k++){
      const x=a.x+dx*k,y=a.y+dy*k;
      result+=' Q'+(x+dx/2+dy*.45)+','+(y+dy/2-dx*.45)+' '+(x+dx)+','+(y+dy);
    }
  }
  return result+'Z';
}
export function arcPath([a,b,c]){
  if(!c)return path([a,b]);
  const x=b.x-a.x,y=b.y-a.y,u=c.x-a.x,v=c.y-a.y;
  const det=x*v-y*u;
  if(Math.abs(det)<1e-6)return path([a,b,c]);
  const r=Math.hypot(x,y)*Math.hypot(u,v)*Math.hypot(x-u,y-v)/(2*Math.abs(det));
  return 'M'+xy(a)+' A'+r+' '+r+' 0 '+(x*(x-u)+y*(y-v)<0?1:0)+' '+(det>0?1:0)+' '+xy(c);
}
export function splinePath(points){
  let result='M'+xy(points[0]);
  for(let i=0;i<points.length-1;i++){
    const b=points[i],c=points[i+1],a=points[i-1]??b,d=points[i+2]??c;
    result+=' C'+xy({x:b.x+(c.x-a.x)/6,y:b.y+(c.y-a.y)/6})+' '+
      xy({x:c.x-(d.x-b.x)/6,y:c.y-(d.y-b.y)/6})+' '+xy(c);
  }
  return result;
}
function brush(points,pressure){
  const edge=side=>points.map((p,i)=>{
    const a=points[i-1]??p,b=points[i+1]??p,dx=b.x-a.x,dy=b.y-a.y;
    const radius=(.5+5*(pressure?.[i]??.5))*side/(Math.hypot(dx,dy)||1);
    return {x:p.x-dy*radius,y:p.y+dx*radius};
  });
  return path(edge(-1).concat(edge(1).reverse()))+'Z';
}
function polygon(points,rings=[points.length]){
  let i=0;
  return rings.map(n=>path(points.slice(i,i+=Math.abs(n)))+'Z').join(' ');
}
function squiggle(a,b){
  const dx=b.x-a.x,dy=b.y-a.y;
  const n=Math.max(1,Math.min(1000,Math.round(Math.hypot(dx,dy)/4)));
  let result='M'+xy(a);
  for(let i=1;i<=n;i++){
    const sign=i%2===0?-1:1;
    result+=' Q'+(a.x+dx*(i-.5)/n-dy/n*.7*sign)+','+(a.y+dy*(i-.5)/n+dx/n*.7*sign)+
      ' '+(a.x+dx*i/n)+','+(a.y+dy*i/n);
  }
  return result;
}
function wrap(text,cols,max){
  const chars=Array.from(text.trim().replace(/\s+/g,' ')),lines=[];
  while(chars.length&&lines.length<max){
    let end=Math.min(cols,chars.length);
    const boundary=chars.slice(0,end+1).lastIndexOf(' ');
    if(end<chars.length&&boundary>0)end=boundary;
    lines.push(chars.splice(0,end).join('').trim());
    if(chars[0]===' ')chars.shift();
  }
  if(chars.length)lines[lines.length-1]+='…';
  return lines;
}
let commentMeasure;
const noteFont='Segoe UI, sans-serif';
const noteStyle={'font-family':noteFont,'font-size':15,'font-weight':600,fill:'#172b44',stroke:'none'};

// Measure with the same font as the SVG. Character counts underestimate wide Cyrillic labels.
function noteLines(message,width,limit){
  const ctx=commentMeasure??=document.createElement('canvas').getContext('2d');
  ctx.font='600 15px '+noteFont;
  const measure=value=>ctx.measureText(value).width;
  const lines=[];
  for(const row of message.trim().split(/\r?\n/)){
    const chars=Array.from(row.trim().replace(/\s+/g,' '));
    while(chars.length){
      if(lines.length===limit){
        const last=Array.from(lines.pop());
        while(last.length&&measure(last.join('')+'…')>width)last.pop();
        lines.push(last.join('').trimEnd()+'…');
        return lines;
      }
      let low=1,high=Math.min(chars.length,Math.ceil(width));
      while(low<high){
        const mid=Math.ceil((low+high)/2);
        if(measure(chars.slice(0,mid).join(''))<=width)low=mid;
        else high=mid-1;
      }
      const split=low<chars.length?chars.lastIndexOf(' ',low):-1;
      lines.push(chars.splice(0,split>0?split:low).join(''));
      if(chars[0]===' ')chars.shift();
    }
  }
  return lines;
}

// A note stays attached to its authored point. Only its display scale and edge inset
// change with the viewport. Keep the drawing or layer color on the outline.
function markupNote(mark,shape,page,point,source,color,label,zoom,rotation){
  const plain=shape.kind==='text',sticky=shape.kind==='sticky';
  const lines=noteLines(label,plain?234:156,4);
  if(!lines.length)return;
  const w=Math.ceil(Math.max(...lines.map(line=>commentMeasure.measureText(line).width)))+18;
  const h=lines.length*20+8;
  const note=svg('g',{class:'markup-note','aria-label':label,...noteStyle});
  const leader=source&&svg('path',{fill:'none'});
  if(source)mark.append(leader,svg('circle',{cx:source.x,cy:source.y,r:3.25,fill:color}));
  note.append(svg('rect',{width:w,height:h,rx:5,fill:plain?'#fff5bf':sticky?'#fff3a2':'white',
    stroke:color,'stroke-width':1.5}));
  if(sticky)note.append(svg('path',{d:'M'+(w-10)+' '+h+'v-10h10Z',fill:'#ecc755'}));
  lines.forEach((line,i)=>{
    const text=svg('text',{x:9,y:19+20*i});
    text.textContent=line;
    note.append(text);
  });
  note.positionNote=(scale,angle)=>{
    // Explicit object rotations and flips belong to the outer markup transform.
    if(shape.angle||shape.flip)angle=0;
    const [width,height]=dimensions(page.width,page.height,angle);
    const unit=Math.min(Math.max(1,1/scale),1.5/scale,width/(w+4),height/(h+4));
    const [ax,ay]=forward(point.x,point.y,page.width,page.height,angle);
    const [sx,sy]=source?forward(source.x,source.y,page.width,page.height,angle):[];
    const x=Math.max(2*unit,Math.min(ax-(plain?9*unit:0),width-(w+2)*unit));
    let top=ay-(plain?19*unit:0);
    // Let a callout above its target grow upward at fit zoom, keeping the leader visible.
    if(source&&ay<sy)top=Math.min(ay,Math.max(ay-h*unit,sy-(h+32)*unit));
    const y=Math.max(2*unit,Math.min(top,height-(h+2)*unit));
    const unturn=(x,y)=>inverse(x,y,page.width,page.height,angle);
    note.setAttribute('transform','translate('+unturn(x,y)+') rotate('+(-angle)+') scale('+unit+')');
    if(!shape.angle&&!shape.flip)mark.noteBounds={
      left:x*scale,top:y*scale,right:(x+w*unit)*scale,bottom:(y+h*unit)*scale
    };
    if(source){
      const px=Math.max(x,Math.min(sx,x+w*unit)),py=Math.max(y,Math.min(sy,y+h*unit));
      leader.setAttribute('d','M'+xy(source)+' L'+unturn(px,py));
    }
  };
  note.positionNote(zoom,rotation);
  mark.append(note);
}

function textBox(mark,box,label,zoom){
  const {x,y,width,height}=box;
  mark.append(svg('rect',{...box,fill:'white','fill-opacity':.97,'stroke-width':1.5}));
  if(!width||!height)return;
  const body=svg('g',{class:'markup-note','aria-label':label,...noteStyle});
  let previous;
  body.positionNote=scale=>{
    const unit=Math.min(Math.max(1,1/scale),width/32,height/24);
    if(previous===unit)return;
    previous=unit;
    body.setAttribute('transform','translate('+x+' '+y+') scale('+unit+')');
    const lines=noteLines(label,width/unit-12,Math.max(1,Math.floor((height/unit-4)/20)));
    body.replaceChildren(...lines.map((line,i)=>{
      const text=svg('text',{x:6,y:17+20*i});
      text.textContent=line;
      return text;
    }));
  };
  body.positionNote(zoom);
  mark.append(body);
}
function cloudComment(mark,shape,page,color,message,zoom,rotation){
  const lines=[];
  for(const row of message.split(/\r?\n/)){
    lines.push(...wrap(row,30,4));
    if(lines.length>3){lines.length=3;lines[2]+='…';break;}
  }
  if(!lines.length)return;
  const ctx=commentMeasure??=document.createElement('canvas').getContext('2d');
  ctx.font='600 13px "Segoe UI", sans-serif';
  const width=Math.ceil(Math.max(...lines.map(line=>ctx.measureText(line).width)))+18;
  const height=lines.length*17+8;
  const note=svg('g',{class:'cloud-comment','aria-label':message,stroke:'none',
    'font-family':'Segoe UI, sans-serif','font-size':13,'font-weight':600});
  note.append(svg('rect',{width,height,rx:5,fill:'white',stroke:color,'stroke-width':1.4}));
  lines.forEach((line,i)=>{
    const text=svg('text',{x:9,y:17+i*17,fill:'#172b44'});
    text.textContent=line;
    note.append(text);
  });
  // Keep the caption upright even when the outline is mirrored or the sheet turns.
  const matrix=mark.transform.baseVal.consolidate()?.matrix.inverse();
  const undo=matrix?'matrix('+[matrix.a,matrix.b,matrix.c,matrix.d,matrix.e,matrix.f].join(' ')+') ':'';
  const corners=world(shape,page,true);
  note.positionComment=(scale,angle)=>{
    const [w,h]=dimensions(page.width,page.height,angle);
    const b=bounds(corners.map(p=>{
      const [x,y]=forward(p.x,p.y,page.width,page.height,angle);
      return {x,y};
    }));
    const unit=Math.min(1/scale,w/(width+4),h/(height+4));
    const gap=6+3*unit,margin=2*unit;
    const below=b.bottom+gap,above=b.top-gap-height*unit;
    const top=below+height*unit+margin<=h?below:above>=margin?above:b.bottom-gap-height*unit;
    const x=Math.max(margin,Math.min(b.left,w-width*unit-margin));
    const y=Math.max(margin,Math.min(top,h-height*unit-margin));
    const [px,py]=inverse(x,y,page.width,page.height,angle);
    note.setAttribute('transform',undo+'translate('+px+' '+py+') rotate('+(-angle)+') scale('+unit+')');
  };
  note.positionComment(zoom,rotation);
  mark.append(note);
}
export function shapeElement(shape,color,instruction,page,image,zoom=1,rotation=0){
  const {kind}=shape,points=shape.points.map(p=>toPage(p,page)),a=points[0],z=points.at(-1);
  const pivot=bounds(points),b=kind==='cloudCallout'?bounds(points.slice(0,2)):pivot;
  const {left:x,top:y,width,height}=b,box={x,y,width,height};
  const label=shape.label||instruction||names[kind]||'Markup';
  const g=svg('g',{stroke:color,'stroke-width':2.5,'stroke-linecap':'round','stroke-linejoin':'round',fill:'none','data-kind':kind});
  if(shape.angle||shape.flip)g.setAttribute('transform','translate('+xy(pivot)+') rotate('+(shape.angle||0)+') scale('+(shape.flip?-1:1)+' 1) translate('+(-pivot.x)+' '+(-pivot.y)+')');
  const append=(tag,attrs)=>{const element=svg(tag,attrs);g.append(element);return element;};
  const draw=(d,attrs={})=>append('path',{d,...attrs});
  const text=(p,value,size=13,attrs={})=>{
    append('text',{x:p.x,y:p.y,fill:color,stroke:'none','font-size':size,...attrs}).textContent=value;
  };
  const center=(p,value,size)=>text(p,value,size,{'text-anchor':'middle','dominant-baseline':'middle','font-weight':600});
  const note=(point,source)=>markupNote(g,shape,page,point,source,color,label,zoom,rotation);
  if(points.length===1&&!['text','pin','sticky','bookmark'].includes(kind)){
    append('circle',{cx:a.x,cy:a.y,r:2.5,fill:color});return g;
  }
  switch(kind){
    case 'pin':append('circle',{cx:a.x,cy:a.y,r:8,fill:color});break;
    case 'text':case 'sticky':note(a);break;
    case 'callout':note(z,a);break;
    case 'cloud':case 'cloudCallout':
      draw(cloud(b),{class:'cloud-outline'});
      if(kind==='cloud'&&instruction?.trim())cloudComment(g,shape,page,color,instruction.trim(),zoom,rotation);
      if(kind==='cloudCallout'&&points.length===3)note(z,{x:Math.max(x,Math.min(b.right,z.x)),y:Math.max(y,Math.min(b.bottom,z.y))});
      break;
    case 'arrow':draw(path(points)+' '+heads(a,z));break;
    case 'leader':{
      const knee={x:z.x+Math.sign(a.x-z.x)*Math.min(24,Math.abs(a.x-z.x)/2),y:z.y};
      draw(path([a,knee,z])+' '+heads(knee,a));
      text({x:z.x,y:z.y-5},label.slice(0,32),12,{'text-anchor':a.x>z.x?'start':'end'});break;
    }
    case 'ellipse':append('ellipse',{cx:b.x,cy:b.y,rx:width/2,ry:height/2});break;
    case 'triangle':
      draw(path([{x:b.x,y},{x:b.right,y:b.bottom},{x,y:b.bottom}])+'Z',{fill:'white','fill-opacity':.75});
      center({x:b.x,y:y+height*.66},(shape.label||instruction||'1').slice(0,5),Math.min(18,height*.28,width*.2));break;
    case 'image':
      append('rect',{...box,fill:image?'white':'none'});
      if(image)append('image',{...box,href:image});break;
    case 'highlight':append('rect',{...box,fill:'#eab308','fill-opacity':.32,stroke:'none'});break;
    case 'rect':append('rect',box);break;
    case 'textbox':textBox(g,box,label,zoom);break;
    case 'stamp':{
      append('rect',{...box,rx:3,'stroke-width':3});
      if(width>10&&height>10)append('rect',{x:x+4,y:y+4,width:width-8,height:height-8,rx:1,'stroke-width':1});
      const value=(shape.label||instruction||'REVIEWED').slice(0,42).toUpperCase();
      center(b,value,Math.min(height*.52,width/(value.length*.8+1)));break;
    }
    case 'hyperlink':case 'region':
      append('rect',{...box,rx:3,'stroke-dasharray':'6 4',fill:color,'fill-opacity':.07});
      text({x:x+3,y:y+Math.min(15,height)},kind==='region'?'↗ Sheet '+(shape.sheet||'?'):'↗ Link',Math.min(13,height*.8));break;
    case 'bookmark':
      draw('M'+xy(a)+'h16v24l-8 -6 -8 6Z',{fill:color});
      text({x:a.x+21,y:a.y+13},label.slice(0,36),12);break;
    case 'polygon':draw(polygon(points,shape.rings),{'fill-rule':'evenodd',fill:color,'fill-opacity':.06});break;
    case 'arc':draw(arcPath(points));break;
    case 'bezier':draw(points.length===4?'M'+xy(a)+' C'+points.slice(1).map(xy).join(' '):path(points));break;
    case 'spline':draw(splinePath(points));break;
    case 'brush':draw(brush(points,shape.pressure),{fill:color,stroke:'none'});break;
    case 'marker':draw(path(points),{'stroke-width':13,opacity:.36});break;
    case 'pencil':draw(path(points),{'stroke-width':1,opacity:.8});break;
    case 'symbol':draw(path(points),{'stroke-width':2});break;
    case 'centerline':draw(path(points),{'stroke-dasharray':'18 5 3 5','stroke-width':1.5});break;
    case 'dimension':{
      const dx=z.x-a.x,dy=z.y-a.y,dist=Math.hypot(dx,dy),nx=-dy/(dist||1),ny=dx/(dist||1);
      const tick=p=>path([{x:p.x-7*nx,y:p.y-7*ny},{x:p.x+7*nx,y:p.y+7*ny}]);
      draw([path(points),heads(a,z,8),heads(z,a,8),tick(a),tick(z)].join(' '),{'stroke-width':1.5});
      const p=mid(a,z);
      text({x:p.x,y:p.y-8},distanceText(dx,dy,shape),12,
        {'text-anchor':'middle',stroke:'white','stroke-width':4,'paint-order':'stroke'});break;
    }
    case 'section':
      draw(path(points),{'stroke-dasharray':'20 4 4 4'});
      for(const p of [a,z]){
        const angle=Math.atan2(z.y-a.y,z.x-a.x)*180/Math.PI;
        draw('M-9 -9L0 -22L9 -9Z',{fill:color,transform:'translate('+xy(p)+') rotate('+angle+')'});
        append('circle',{cx:p.x,cy:p.y,r:12,fill:'white'});
        center(p,(shape.label||instruction||'A').slice(0,3),10);
      }break;
    case 'underline':draw(path([{x:a.x,y:b.bottom},{x:z.x,y:b.bottom}]),{'stroke-width':1.6});break;
    case 'strike':draw(path([{x:a.x,y:b.y},{x:z.x,y:b.y}]),{'stroke-width':1.6});break;
    case 'squiggly':draw(squiggle({x:a.x,y:b.bottom},{x:z.x,y:b.bottom}),{'stroke-width':1.6});break;
    default:draw(path(points));
  }
  return g;
}

export function selectionLayer(items,page,zoom,activeIndex){
  const layer=svg('g',{class:'selection-overlay','pointer-events':'none'});
  const unit=1/zoom;
  for(const item of items){
    const b=bounds(world(item.shape,page,true)),color=item.shape.locked?'#a55c00':'#0075aa';
    layer.append(svg('rect',{x:b.left-4*unit,y:b.top-4*unit,width:b.width+8*unit,height:b.height+8*unit,
      fill:'none',stroke:color,'stroke-width':unit,'stroke-dasharray':4*unit+' '+3*unit}));
    if(item.shape.locked||items.length!==1||single.has(item.shape.kind))continue;
    const pts=world(item.shape,page);
    if(['bezier','arc','spline'].includes(item.shape.kind))layer.append(svg('path',{d:path(pts),stroke:color,
      'stroke-width':unit,'stroke-dasharray':3*unit+' '+3*unit,fill:'none'}));
    for(let i=0;i<pts.length;i++){
      const p=pts[i];
      if(i&&i!==pts.length-1&&i!==activeIndex&&pts.length>160&&i%Math.ceil(pts.length/160)!==0)continue;
      layer.append(svg('circle',{cx:p.x,cy:p.y,r:4.5*unit,stroke:color,'stroke-width':1.5*unit,
        fill:activeIndex===i?color:'white','pointer-events':'all','data-vertex':i}));
    }
  }
  return layer;
}
