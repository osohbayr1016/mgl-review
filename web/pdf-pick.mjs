// Work in the displayed PDF viewport (including CropBox, UserUnit and PDF rotation).
// The viewer undoes its own transient zoom and rotation before calling us.
const unit = [0, 0, 1, 1];
const codes = ['M', 'L', 'C', 'Q', 'Z'];
const lengths = [2, 2, 6, 4, 0];
function pathData(commands) {
  if (!commands || !commands.length || commands.length > 60000) return null;
  let d = '';
  for (let i = 0; i < commands.length;) {
    const code = commands[i++];
    if (!codes[code]) return null;
    d += codes[code];
    for (let j = 0; j < lengths[code]; j++) d += commands[i++] + ' ';
  }
  return d;
}
function inside(m, b, x, y, pad = 0) {
  const dx = x - m.e, dy = y - m.f, det = m.a*m.d - m.b*m.c;
  if (!det) return false;
  const u = (m.d*dx - m.c*dy)/det, v = (m.a*dy - m.b*dx)/det;
  const pu = pad*Math.hypot(m.d,m.c)/Math.abs(det), pv = pad*Math.hypot(m.a,m.b)/Math.abs(det);
  return u >= b[0]-pu && u <= b[2]+pu && v >= b[1]-pv && v <= b[3]+pv;
}
function size(m, b) {
  return Math.abs((m.a*m.d-m.b*m.c)*(b[2]-b[0])*(b[3]-b[1]));
}
const rectangle = 'M0 0H1V1H0Z';
const matrix = m => [m.a,m.b,m.c,m.d,m.e,m.f];
const identity = [1,0,0,1,0,0];
const maxChoices = 8;

// One PDF stroke can paint an entire plan. Test each edge in displayed paper
// coordinates so unrelated subpaths and non-uniform transforms don't affect it.
function strokeHits(commands, m, x, y, tolerance, ctx, offer) {
  let px, py, startX, startY;
  for (let i=0; i<commands.length;) {
    const code=commands[i++], n=lengths[code];
    if (n==null || i+n>commands.length) return;
    i+=n;
    const u=commands[i-2], v=commands[i-1];
    const qx=code===4 ? startX : m.a*u+m.c*v+m.e;
    const qy=code===4 ? startY : m.b*u+m.d*v+m.f;
    if (code===0) {
      startX=qx;
      startY=qy;
    } else if (code===1 || code===4) {
      const dx=qx-px, dy=qy-py, length2=dx*dx+dy*dy;
      if (length2>0) {
        const t=Math.max(0,Math.min(1,((x-px)*dx+(y-py)*dy)/length2));
        const ax=px+t*dx, ay=py+t*dy, distance2=(x-ax)**2+(y-ay)**2;
        if (distance2<=tolerance*tolerance) {
          offer(Math.sqrt(distance2),'PDF line',`M${px} ${py} L${qx} ${qy}`,ax,ay);
        }
      }
    } else {
      // A cubic can bow well outside its chord. Test its actual curve.
      let d=`M${px} ${py} ${codes[code]}`;
      let left=px, right=px, top=py, bottom=py;
      for (let j=i-n; j<i; j+=2) {
        const cx=m.a*commands[j]+m.c*commands[j+1]+m.e;
        const cy=m.b*commands[j]+m.d*commands[j+1]+m.f;
        left=Math.min(left,cx); right=Math.max(right,cx);
        top=Math.min(top,cy); bottom=Math.max(bottom,cy);
        d+=cx+' '+cy+' ';
      }
      if (x>=left-tolerance && x<=right+tolerance && y>=top-tolerance && y<=bottom+tolerance) {
        const path=new Path2D(d);
        ctx.lineWidth=tolerance*2;
        if (ctx.isPointInStroke(path,x,y)) {
          let lo=0, hi=tolerance;
          for (let k=0;k<7;k++) {
            ctx.lineWidth=lo+hi;
            if (ctx.isPointInStroke(path,x,y)) hi=(lo+hi)/2;
            else lo=(lo+hi)/2;
          }
          offer(hi,'PDF curve',d,x,y);
        }
      }
    }
    px=qx;
    py=qy;
  }
}

export async function pickPDFObject(page, OPS, config, point, scale, signal) {
  const viewport = page.getViewport({scale:1});
  const base = new DOMMatrix(viewport.transform);
  const x = point.x * viewport.width, y = point.y * viewport.height;
  const tolerance = Math.min(24, 5/scale);
  const [list, text] = await Promise.all([
    page.getOperatorList({annotationMode:0}),
    page.getTextContent({includeMarkedContent:true}).catch(() => ({items:[]}))
  ]);
  signal.throwIfAborted();
  const ctx = document.createElement('canvas').getContext('2d');
  ctx.lineCap = ctx.lineJoin = 'round';
  const stack = [], marked = [], groups = [];
  const choices = [];
  let placements = 0, imageArea = 0, imageHit;
  let visible = true, layer, m = base, clipped = false, clip = null;
  let fillColor = '#000000', strokeColor = '#000000', fillAlpha = 1, strokeAlpha = 1;
  function consider(score, label, d, transform, fill, anchor) {
    if (choices.length===maxChoices && score>=choices.at(-1).score) return;
    if (choices.some(c=>c.d===d && c.transform.every((v,i)=>v===transform[i]))) return;
    const index=choices.findIndex(c=>score<=c.score);
    choices.splice(index<0 ? choices.length : index,0,{score,label,d,transform,fill,anchor,layer});
    if (choices.length>maxChoices) choices.pop();
  }
  function edge(distance,label,d,ax,ay) {
    const anchor={x:Math.min(1,Math.max(0,ax/viewport.width)),y:Math.min(1,Math.max(0,ay/viewport.height))};
    consider(distance/tolerance,label,d,identity,false,anchor);
  }
  function image(transform, mask=false) {
    if (!visible || !fillAlpha) return;
    const area=size(transform,unit)/(viewport.width*viewport.height);
    // Count placements even when the click is outside their individual clips.
    placements++;
    imageArea+=area;
    if (!clipped && inside(transform,unit,x,y) && (!imageHit || area<=imageHit.area))
      imageHit={area,transform:matrix(transform),mask,layer};
  }
  const start = performance.now();
  let lastYield = start;
  for (let i = 0; i < list.fnArray.length; ++i) {
    if (!(i % 1024) && performance.now()-lastYield > 10) {
      await new Promise(resolve => setTimeout(resolve, 0));
      signal.throwIfAborted();
      lastYield = performance.now();
      if (lastYield - start > 3000) throw Error('Drawing too complex');
    }
    const op = list.fnArray[i], a = list.argsArray[i];
    switch (op) {
      case OPS.save:
      case OPS.paintFormXObjectBegin:
        stack.push({m,clipped,fillColor,strokeColor,fillAlpha,strokeAlpha});
        if (op === OPS.paintFormXObjectBegin) {
          if (a[0]) m = m.multiply(new DOMMatrix(a[0]));
          if (a[1] && !inside(m,a[1],x,y)) clipped = true;
        }
        break;
      case OPS.restore:
      case OPS.paintFormXObjectEnd:
        if (stack.length) ({m,clipped,fillColor,strokeColor,fillAlpha,strokeAlpha} = stack.pop());
        break;
      case OPS.transform: m = m.multiply(new DOMMatrix(a)); break;
      case OPS.setFillRGBColor: fillColor=a[0]; break;
      case OPS.setStrokeRGBColor: strokeColor=a[0]; break;
      case OPS.setFillColorN: fillColor='pattern'; break;
      case OPS.setStrokeColorN: strokeColor='pattern'; break;
      case OPS.setFillTransparent: fillColor=null; break;
      case OPS.setStrokeTransparent: strokeColor=null; break;
      case OPS.setGState:
        for (const [key,value] of a[0]) {
          if (key==='ca') fillAlpha=value;
          if (key==='CA') strokeAlpha=value;
        }
        break;
      case OPS.beginMarkedContent:
      case OPS.beginMarkedContentProps:
        marked.push({visible,layer});
        if (a?.[0] === 'OC') {
          const id=a[1]?.id, style=config.reviewStyles?.get(id);
          visible = visible && config.isVisible(a[1]) && style?.opacity!==0;
          if (id) layer=config.getGroup(id)?.name;
          groups.push({visible,layer});
        }
        break;
      case OPS.endMarkedContent: ({visible,layer}=marked.pop()??{visible:true}); break;
      case OPS.clip: clip = 'nonzero'; break;
      case OPS.eoClip: clip = 'evenodd'; break;
      case OPS.constructPath: {
        const rule = clip;
        clip = null;
        if (!visible || clipped) break;
        const [paint, data, box] = a;
        if (!box || !inside(m,box,x,y,tolerance)) {
          if (rule) clipped = true;
          break;
        }
        const commands=data[0];
        const stroke=strokeAlpha && strokeColor && strokeColor!=='#ffffff' &&
          [OPS.stroke,OPS.closeStroke,OPS.fillStroke,OPS.eoFillStroke,OPS.closeFillStroke,OPS.closeEOFillStroke].includes(paint);
        // White knockout rectangles are common behind labels and on top of scans.
        const fill=fillAlpha && fillColor && fillColor!=='#ffffff' &&
          paint!==OPS.endPath && paint!==OPS.stroke && paint!==OPS.closeStroke;
        if (rule || fill) {
          const d=pathData(commands);
          if (d) {
            const path=new Path2D();
            path.addPath(new Path2D(d),m);
            if (rule) clipped=!ctx.isPointInPath(path,x,y,rule);
            const even=[OPS.eoFill,OPS.eoFillStroke,OPS.closeEOFillStroke].includes(paint);
            if (!clipped && fill && ctx.isPointInPath(path,x,y,even?'evenodd':'nonzero')) {
              consider(10+size(m,box)/(viewport.width*viewport.height),'PDF shape',d,matrix(m),true);
            }
          }
        }
        if (!clipped && stroke && commands?.length<=600000) {
          strokeHits(commands,m,x,y,tolerance,ctx,edge);
        }
        break;
      }
      case OPS.paintImageXObject:
      case OPS.paintInlineImageXObject:
      case OPS.paintImageMaskXObject:
        image(m,op===OPS.paintImageMaskXObject);
        break;
      case OPS.paintImageXObjectRepeat: {
        if (!visible) break;
        const [,sx,sy,positions] = a;
        for (let j=0; j<Math.min(positions.length,20000); j+=2)
          image(m.translate(positions[j],positions[j+1]).scale(sx,sy));
        break;
      }
    }
  }
  const items = text.items.slice(0,100000);
  const aligned = groups.length === items.filter(item=>item.tag==='OC').length;
  const textStack = [];
  let group = 0;
  visible=true;
  layer=undefined;
  for (const item of items) {
    if (item.type==='beginMarkedContent' || item.type==='beginMarkedContentProps') {
      textStack.push({visible,layer});
      if (item.tag==='OC') ({visible,layer}=aligned ? groups[group++] : {visible:false});
      continue;
    }
    if (item.type==='endMarkedContent') { ({visible,layer}=textStack.pop()??{visible:true}); continue; }
    if (!visible || !item.str?.trim() || !item.width) continue;
    const t = item.transform, w = Math.hypot(t[0],t[1]);
    if (!w) continue;
    const style = text.styles[item.fontName];
    const box = base.multiply(new DOMMatrix(t)).translate(0,(style?.ascent ?? .8)-1).scale(item.width/w,1);
    if (inside(box,unit,x,y)) consider(.25,'PDF text · '+item.str.slice(0,160),rectangle,matrix(box),true);
  }
  // A tiled export's arbitrary storage rectangles are not drawing objects.
  if (imageHit) {
    const tiled=placements>=8 && imageArea>=.2;
    if (imageHit.mask || tiled || imageHit.area>=.5) {
      if (!choices.length) return {raster:true};
    } else {
      layer=imageHit.layer;
      consider(40+imageHit.area,'PDF image',rectangle,imageHit.transform,true);
    }
  }
  const [winner,...alternatives]=choices;
  if (winner) return {...winner,alternatives};
}
