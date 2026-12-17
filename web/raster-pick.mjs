// Trace visible ink only. A raster export has neither path nor model identities.
// Work in the unrotated paper's coordinate space, using the same preview and
// detail canvases the viewer already has. Never sample markup or hidden layers.
const radius=256, side=2*radius+1;

export function pickRaster(paper,page,point,zoom) {
  const sources=[];
  for (const tile of paper.querySelectorAll('.sheet-tiles > :is(canvas,img)')) {
    if (tile.style.visibility==='hidden' || !tile.width || !tile.height ||
        tile.complete===false || getComputedStyle(tile).visibility!=='visible') continue;
    const preview=tile.classList.contains('prepared-sheet');
    const x=preview ? 0 : parseFloat(tile.style.left), y=preview ? 0 : parseFloat(tile.style.top);
    const w=preview ? page.width : parseFloat(tile.style.width), h=preview ? page.height : parseFloat(tile.style.height);
    if (w>0 && h>0) sources.push({tile,x,y,w,h,scale:(tile.naturalWidth||tile.width)/w});
  }
  if (!sources.length) return;
  sources.sort((a,b)=>a.scale-b.scale);
  const scale=Math.min(2*zoom,sources.at(-1).scale);
  const x0=point.x*page.width-side/(2*scale), y0=point.y*page.height-side/(2*scale);
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=side;
  try {
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    ctx.fillStyle='white';
    ctx.fillRect(0,0,side,side);
    for (const {tile,x,y,w,h} of sources) {
      if (x+w<x0 || y+h<y0 || x>x0+side/scale || y>y0+side/scale) continue;
      ctx.drawImage(tile,(x-x0)*scale,(y-y0)*scale,w*scale,h*scale);
    }
    const rgba=ctx.getImageData(0,0,side,side).data;
    const gray=new Uint8Array(side*side);
    for (let i=0;i<gray.length;i++) gray[i]=(rgba[i*4]+2*rgba[i*4+1]+rgba[i*4+2])>>2;
    const hit=traceInk(gray,side,Math.min(5/zoom,24)*scale);
    if (!hit) return;
    return {...hit,transform:[1/scale,0,0,1/scale,x0,y0],
      anchor:{x:(x0+(hit.x+.5)/scale)/page.width,y:(y0+(hit.y+.5)/scale)/page.height}};
  } finally { canvas.width=canvas.height=0; }
}

// Find a dark stroke with lighter paper on both sides. A uniform patch, a
// photo boundary or the edge of a white tile alone is not a line.
export function traceInk(gray,width,tolerance) {
  const center=width>>1, reach=Math.ceil(tolerance);
  let x,y,cutoff,best=Infinity;
  for (let dy=-reach;dy<=reach;dy++) for (let dx=-reach;dx<=reach;dx++) {
    const distance=Math.hypot(dx,dy);
    if (distance>tolerance+.5) continue;
    const i=(center+dy)*width+center+dx;
    let background=0;
    for (const step of [4,4*width,3*width+3,3*width-3]) {
      background=Math.max(background,Math.min(gray[i-step],gray[i+step]));
    }
    const contrast=background-gray[i];
    if (contrast<35) continue;
    const score=distance+1.5*(1-contrast/255);
    if (score<best) {
      best=score; x=center+dx; y=center+dy;
      cutoff=gray[i]+contrast*.58;
    }
  }
  if (x==null) return;
  const dark=(a,b)=>gray[Math.round(b)*width+Math.round(a)]<=cutoff;
  // Follow the best supported straight run through the seed. Allow a single
  // pixel of aliasing, but stop at gaps or where the line opens into a fill.
  function extent(dx,dy) {
    let end=0;
    for (let n=1;n<center;n++) {
      const a=x+n*dx,b=y+n*dy;
      if (a<5 || b<5 || a>=width-5 || b>=width-5) break;
      if ((dark(a,b)||dark(a-dy,b+dx)||dark(a+dy,b-dx)) &&
          !(dark(a-4*dy,b+4*dx)&&dark(a+4*dy,b-4*dx))) end=n;
      else if (n-end>2) break;
    }
    return end;
  }
  let length=0, line;
  for (let i=0;i<180;i++) {
    const a=i*Math.PI/180, dx=Math.cos(a), dy=Math.sin(a);
    const before=extent(-dx,-dy), after=extent(dx,dy);
    if (before+after<=length) continue;
    length=before+after;
    line=`M${x+.5-before*dx} ${y+.5-before*dy} L${x+.5+after*dx} ${y+.5+after*dy}`;
  }
  if (length>=16) return {label:'Image line',d:line,x,y};

  // Short, isolated symbols can be selected as connected ink. Bound both
  // exploration and SVG output, and never outline the edge of the sample.
  const pixels=new Set([y*width+x]);
  for (const i of pixels) {
    const a=i%width,b=Math.floor(i/width);
    if (!a || !b || a===width-1 || b===width-1 || pixels.size>1536) return;
    for (const offset of [-width-1,-width,1-width,-1,1,width-1,width,width+1]) {
      if (gray[i+offset]<=cutoff) pixels.add(i+offset);
    }
  }
  if (pixels.size<6) return;
  let d='';
  for (const i of pixels) {
    if (pixels.has(i-1)) continue;
    let n=1;
    while (pixels.has(i+n)) n++;
    d+=`M${i%width} ${Math.floor(i/width)+.5}h${n}`;
  }
  return {label:'Image detail',d,x,y};
}
