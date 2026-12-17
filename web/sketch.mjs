import {glyphs,positions} from './emoji-glyphs.mjs';
// Only share geometry and a validated emoji index, never free-form draft text.
const kinds = new Set(['pen','pin','rect','ellipse','arrow','cloud','callout','highlight','text',
  'line','polyline','polygon','spline','arc','bezier','triangle','marker','pencil','brush',
  'cloudCallout','leader','section','centerline','dimension','underline','strike','squiggly']);
const limit = 48;
export function sketchOf(item) {
  if (!item?.shape?.points.length) return;
  const {kind,points} = item.shape;
  const count = Math.min(limit, points.length);
  const xy = [];
  for (let i=0;i<count;i++) {
    const p=points[Math.round(i*(points.length-1)/Math.max(1,count-1))];
    xy.push(Math.round(p.x*10000),Math.round(p.y*10000));
  }
  const icon=kind==='pin'?positions.get(item.shape.label):undefined;
  return {kind:kinds.has(kind)?kind:kind==='symbol'?'pen':count===1?'pin':'rect',icon,
    xy, layer:item.layer_id || 'base', tick:Math.floor(Date.now()/1500)};
}

export function checkedSketch(value) {
  if (!value) return;
  const {kind,xy,layer,tick}=value;
  if (!kinds.has(kind) || !Array.isArray(xy) || !xy.length || xy.length>limit*2 || xy.length%2 ||
      !xy.every(n=>Number.isInteger(n)&&n>=0&&n<=10000) ||
      typeof layer!=='string'|| !/^(base|[a-f0-9]{32})$/.test(layer) || !Number.isSafeInteger(tick)) return;
  const icon=kind==='pin'&&xy.length===2&&Number.isInteger(value.icon)&&value.icon>=0&&value.icon<glyphs.length?value.icon:undefined;
  return {kind,xy,layer,tick,icon};
}

export function sketchShape({kind,xy,icon}) {
  const points=[];
  for(let i=0;i<xy.length;i+=2)points.push({x:xy[i]/10000,y:xy[i+1]/10000});
  return {kind:points.length===1?'pin':kind,points,...(icon!=null?{label:glyphs[icon]}:{})};
}
