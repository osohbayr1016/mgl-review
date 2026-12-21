// Shared by Pages and the workspace. Point order is canonical, independent of viewer rotation.
export const tools = {
  Basic: {line:'Line',arrow:'Arrow',rect:'Rectangle',ellipse:'Ellipse',polygon:'Polygon',pin:'Pin'},
  Advanced: {polyline:'Polyline',arc:'Arc',spline:'Spline',bezier:'Bézier curve'},
  Freehand: {pen:'Pen',pencil:'Pencil',marker:'Marker',brush:'Pressure brush'},
  Revision: {cloud:'Revision cloud',cloudCallout:'Cloud with callout',triangle:'Revision triangle'},
  Text: {textbox:'Text box',text:'Typewriter',callout:'Callout',sticky:'Sticky note'},
  'Text review': {highlight:'Highlight',underline:'Underline',strike:'Strikethrough',squiggly:'Squiggly'},
  Engineering: {centerline:'Centerline',dimension:'Dimension',leader:'Leader',section:'Section marker'},
  Shapes: {symbol:'Custom symbol',stamp:'Stamp',image:'Image'},
  Navigation: {hyperlink:'Hyperlink',bookmark:'Bookmark',region:'Linked region'}
};
export const names = Object.assign({}, ...Object.values(tools));
export const freehand = new Set([...Object.keys(tools.Freehand),'symbol']);
export const multi = new Set(['polyline','spline','polygon','arc','bezier','cloudCallout']);
export const boxes = new Set(['rect','ellipse','cloud','triangle','textbox','highlight','stamp','image','region','hyperlink']);
export const single = new Set(['text','pin','sticky','bookmark']);
export const flexible = new Set([...freehand,'polyline','polygon','spline']);
export const paths = new Set(['line','arrow','polyline','pen','pencil','marker','centerline','leader']);
export function limits(kind) {
  if (single.has(kind)) return [1,1];
  if (flexible.has(kind)) return [['polygon','spline'].includes(kind)?3:2,2048];
  const count = kind==='bezier'?4:['arc','cloudCallout'].includes(kind)?3:2;
  return [count,count];
}
export function safeLink(value) {
  if(typeof value!=='string'||value.length>2048||!/^https?:\/\/[^/\s]/i.test(value)||/[\\\s\u0000-\u001f]/.test(value))return false;
  try {
    const url=new URL(value);
    return !url.username&&!url.password&&!!url.hostname;
  } catch {return false;}
}
// The primary shape owns the attachment. Legacy members inherit the issue page.
export const maxTaskMarkups=500;
export function taskShapes(shape){
  if(!shape.additional)return [shape];
  const {additional,...first}=shape;
  return [first,...additional];
}
export function taskSheets(issue){
  if(!issue.shape?.additional?.length)return [issue];
  const groups=new Map();
  for(const shape of taskShapes(issue.shape)){
    const page=shape.page??issue.page;
    if(!groups.has(page))groups.set(page,[]);
    groups.get(page).push(shape);
  }
  return [...groups].sort(([a],[b])=>a-b).map(([page,[first,...additional]])=>({
    ...issue,page,anchor:first.points[0],shape:additional.length?{...first,additional}:first
  }));
}
export function markComment(shape,instruction,index){
  // Repeating a full task instruction on every cloud obscures the drawing.
  return shape.kind==='cloud'?shape.note?.trim()||shape.label||(index?'':instruction):instruction;
}
export function checkedTaskShape(input,pages=Number.MAX_SAFE_INTEGER){
  if(input?.additional===undefined)return checkedShape(input,pages);
  if(!Array.isArray(input.additional)||input.additional.length>=maxTaskMarkups)
    throw Error('A task can contain up to '+maxTaskMarkups+' markups');
  const [first,...additional]=taskShapes(input).map(shape=>{
    const clean=checkedShape(shape,pages);
    // Notes belong to individual task members. Labels can be drawing text or an emoji.
    if(shape.note!==undefined){
      if(typeof shape.note!=='string'||shape.note.length>1000)throw Error('Invalid markup note');
      clean.note=shape.note;
    }
    if(shape.page!==undefined){
      if(!Number.isSafeInteger(shape.page)||shape.page<1||shape.page>pages)throw Error('Invalid markup page');
      clean.page=shape.page;
    }
    return clean;
  });
  if(additional.some(shape=>shape.kind==='image'))throw Error('Only the first task markup can be an image');
  return {...first,additional};
}
export function checkedShape(input, pages=Number.MAX_SAFE_INTEGER) {
  const check=(ok,message='Invalid markup')=>{if(!ok)throw Error(message);};
  const {kind,points}=input??{};
  check(input?.additional===undefined,'Unexpected nested markups');
  check(typeof kind==='string'&&Object.hasOwn(names,kind));
  const [min,max]=limits(kind);
  check(Array.isArray(points)&&points.length>=min&&points.length<=max);
  const unit=n=>Number.isFinite(n)&&n>=0&&n<=1;
  const shape={kind,points:points.map(p=>{
    check(p&&unit(p.x)&&unit(p.y),'Invalid markup coordinates');
    return {x:p.x,y:p.y};
  })};
  if(kind==='image')check(points[0].x!==points[1].x&&points[0].y!==points[1].y,'Select an image area');
  if(kind==='brush'){
    check(Array.isArray(input.pressure)&&input.pressure.length===points.length&&input.pressure.every(unit),'Invalid pen pressure');
    shape.pressure=input.pressure.slice();
  }
  if(kind==='polygon'&&input.rings!==undefined){
    const {rings}=input;
    check(Array.isArray(rings)&&rings.length>0&&rings.length<=682&&rings[0]>0&&
      rings.every(n=>Number.isInteger(n)&&Math.abs(n)>=3)&&rings.reduce((s,n)=>s+Math.abs(n),0)===points.length,'Invalid polygon rings');
    shape.rings=rings.slice();
  }
  if(kind==='region'){
    check(Number.isSafeInteger(input.sheet)&&input.sheet>=1&&input.sheet<=pages,'Choose an existing sheet');
    shape.sheet=input.sheet;
  }
  if(kind==='hyperlink'){
    check(safeLink(input.url),'Enter an HTTP or HTTPS URL without credentials');
    shape.url=input.url;
  }
  if(kind==='dimension'&&['scale','scaleY','unit','precision'].some(k=>input[k]!==undefined)){
    check(Number.isFinite(input.scale)&&input.scale>0&&input.scale<=1e12,'Invalid sheet scale');
    shape.scale=input.scale;
    if(input.scaleY!==undefined){
      check(Number.isFinite(input.scaleY)&&input.scaleY>0&&input.scaleY<=1e12,'Invalid vertical scale');
      shape.scaleY=input.scaleY;
    }
    if(input.unit!==undefined){
      check(['mm','cm','m','in','ft'].includes(input.unit),'Invalid length unit');
      shape.unit=input.unit;
    }
    if(input.precision!==undefined){
      check(Number.isInteger(input.precision)&&input.precision>=0&&input.precision<=6,'Invalid precision');
      shape.precision=input.precision;
    }
  }
  if(input.angle!==undefined){
    check(Number.isFinite(input.angle)&&Math.abs(input.angle)<=360);
    shape.angle=input.angle;
  }
  for(const key of ['flip','locked'])if(input[key]!==undefined){
    check(typeof input[key]==='boolean');
    shape[key]=input[key];
  }
  if(input.label!==undefined){
    check(typeof input.label==='string'&&input.label.length<=256,'Invalid markup label');
    shape.label=input.label;
  }
  return shape;
}
