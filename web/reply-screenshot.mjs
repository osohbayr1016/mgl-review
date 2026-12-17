// All coordinates are CSS pixels in the visible, rotated viewport.
export function cropBox(start, end, sheet, viewport) {
  const left = Math.max(sheet.left, viewport.left, Math.min(start.x, end.x));
  const top = Math.max(sheet.top, viewport.top, Math.min(start.y, end.y));
  const right = Math.min(sheet.right, viewport.right, Math.max(start.x, end.x));
  const bottom = Math.min(sheet.bottom, viewport.bottom, Math.max(start.y, end.y));
  if (right - left < 8 || bottom - top < 8) return null;
  return {left, top, right, bottom, width:right-left, height:bottom-top};
}

const intersects = (a,b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

// A missing tile must not turn into a white patch in a drawing sent for review.
export function coversCrop(box, rects) {
  const edges = [box.left,box.right,...rects.flatMap(r=>[r.left,r.right])
    .filter(x=>x>box.left && x<box.right)].sort((a,b)=>a-b);
  const rows = [...rects].sort((a,b)=>a.top-b.top);
  for (let i=1; i<edges.length; i++) {
    const x = (edges[i-1]+edges[i])/2;
    let y = box.top;
    for (const r of rows) {
      if (r.left<=x && r.right>=x && r.top<=y+0.01) y=Math.max(y,r.bottom);
    }
    if (y+0.01 < box.bottom) return false;
  }
  return true;
}

export function dataURL(blob) {
  return new Promise((resolve,reject)=>{
    const reader = new FileReader();
    reader.onload = ()=>resolve(reader.result);
    reader.onerror = ()=>reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function embeddedImage(path,signal) {
  const response = await fetch(path,{signal,mode:'same-origin'});
  if (!response.ok) throw Error('A markup image is unavailable. Try again.');
  return dataURL(await response.blob());
}

async function drawMarkups(ctx,sheet,box,angle,signal) {
  // Copy published, visible drawing marks only. Omit draft text, cursors and handles.
  const svg = document.implementation.createDocument('http://www.w3.org/2000/svg','svg').documentElement;
  const group = svg.ownerDocument.createElementNS(svg.namespaceURI,'g');
  svg.append(group);
  for (const mark of sheet.overlay.querySelectorAll(':scope > [data-issue]')) {
    if (!intersects(mark.getBoundingClientRect(),box)) continue;
    const copy = mark.cloneNode(true);
    copy.querySelector('.reaction-badge')?.remove();
    group.append(copy);
  }
  if (!group.childElementCount) return;
  const {width,height} = sheet.spec, page = sheet.paper.getBoundingClientRect();
  const scale = (angle%180 ? page.height : page.width)/width;
  const cx = page.left+page.width/2-box.left, cy = page.top+page.height/2-box.top;
  group.setAttribute('transform',`translate(${cx} ${cy}) rotate(${angle}) scale(${scale}) translate(${-width/2} ${-height/2})`);
  svg.setAttribute('font-family','Segoe UI, sans-serif');
  svg.setAttribute('viewBox',`0 0 ${box.width} ${box.height}`);
  svg.setAttribute('preserveAspectRatio','none');
  svg.setAttribute('width',ctx.canvas.width);
  svg.setAttribute('height',ctx.canvas.height);
  const images = new Map();
  for (const image of group.querySelectorAll('image')) {
    const path = image.getAttribute('href');
    if (!images.has(path)) images.set(path,await embeddedImage(path,signal));
    image.setAttribute('href',images.get(path));
  }
  const source = new Blob([new XMLSerializer().serializeToString(svg)],{type:'image/svg+xml'});
  const image = new Image();
  image.src = URL.createObjectURL(source);
  try {
    await image.decode();
    ctx.resetTransform();
    ctx.drawImage(image,0,0);
  } finally { URL.revokeObjectURL(image.src); }
}

async function capture(sheet,box,angle,signal) {
  const tiles = [...sheet.tiles.children].filter(tile=>getComputedStyle(tile).visibility==='visible' &&
    (tile.tagName==='IMG' ? tile.complete && tile.naturalWidth : tile.width && tile.height))
    .map(tile=>({tile,rect:tile.getBoundingClientRect()})).filter(({rect})=>intersects(rect,box))
    .sort((a,b)=>Number(a.tile.style.zIndex)-Number(b.tile.style.zIndex));
  if (!coversCrop(box,tiles.map(t=>t.rect))) throw Error('Wait for the drawing to load, then drag again.');
  const canvas = document.createElement('canvas');
  const scale = Math.min(2,1600/Math.max(box.width,box.height));
  canvas.width = Math.round(box.width*scale);
  canvas.height = Math.round(box.height*scale);
  const ctx = canvas.getContext('2d',{alpha:false});
  ctx.fillStyle = 'white';
  ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.scale(canvas.width/box.width,canvas.height/box.height);
  for (const {tile,rect} of tiles) {
    const w = angle%180 ? rect.height : rect.width, h = angle%180 ? rect.width : rect.height;
    ctx.save();
    ctx.translate(rect.left+rect.width/2-box.left,rect.top+rect.height/2-box.top);
    ctx.rotate(angle*Math.PI/180);
    ctx.drawImage(tile,-w/2,-h/2,w,h);
    ctx.restore();
  }
  await drawMarkups(ctx,sheet,box,angle,signal);
  for (const quality of [.94,.85,.72,.55]) {
    signal.throwIfAborted();
    const blob = await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',quality));
    if (blob && blob.size<=512*1024) return blob;
  }
  throw Error('Select a smaller area of the drawing.');
}

export function selectScreenshot({viewport,sheets,valid}) {
  const dialog = document.createElement('dialog');
  dialog.className = 'screenshot-selector';
  dialog.setAttribute('aria-label','Reply with Screenshot');
  const bar = document.createElement('div'), hint = document.createElement('span');
  const cancel = document.createElement('button'), outline = document.createElement('div');
  hint.setAttribute('role','status');
  hint.textContent = 'Drag over the drawing to capture an area';
  cancel.textContent = 'Cancel';
  cancel.onclick = ()=>dialog.close();
  outline.className = 'screenshot-box';
  outline.hidden = true;
  bar.append(hint,cancel);
  dialog.append(bar,outline);
  document.body.append(dialog);
  const controller = new AbortController();
  let drag, busy = false, result;
  function reset() {
    drag = null;
    outline.hidden = true;
  }
  function selection(e) {
    return cropBox(drag.start,e,drag.rect,viewport.getBoundingClientRect());
  }
  dialog.onpointerdown = e=>{
    if (busy || drag || e.button!==0 || !e.isPrimary || e.target!==dialog) return;
    const bounds=viewport.getBoundingClientRect();
    if (e.x<bounds.left || e.x>bounds.right || e.y<bounds.top || e.y>bounds.bottom) return;
    const sheet = [...sheets()].find(s=>{
      const r=s.stage.getBoundingClientRect();
      return s.spec && e.x>=r.left && e.x<=r.right && e.y>=r.top && e.y<=r.bottom;
    });
    if (!sheet || !viewport.contains(sheet.stage)) return;
    dialog.setPointerCapture(e.pointerId);
    drag = {sheet,id:e.pointerId,start:{x:e.x,y:e.y},rect:sheet.stage.getBoundingClientRect(),angle:sheet.rotation};
  };
  dialog.onpointermove = e=>{
    if (drag?.id!==e.pointerId) return;
    const box = selection(e);
    outline.hidden = !box;
    if (box) Object.assign(outline.style,{left:box.left+'px',top:box.top+'px',width:box.width+'px',height:box.height+'px'});
  };
  dialog.onlostpointercapture = e=>{ if (drag?.id===e.pointerId) reset(); };
  dialog.onpointerup = async e=>{
    if (drag?.id!==e.pointerId) return;
    const {sheet,rect,angle:rotation} = drag, box = selection(e);
    drag = null;
    if (!box) { reset(); hint.textContent='Drag a larger area on one sheet'; return; }
    const current = sheet.stage.getBoundingClientRect();
    if (!valid() || rotation!==sheet.rotation || ['x','y','width','height'].some(k=>rect[k]!==current[k])) {
      reset();
      hint.textContent='The drawing moved. Select the area again.';
      return;
    }
    busy = true;
    hint.textContent = 'Preparing screenshot…';
    try {
      const blob = await capture(sheet,box,rotation,controller.signal);
      if (!dialog.open) return;
      if (valid()) result=blob;
      dialog.close();
    } catch (error) {
      reset();
      hint.textContent = error.message;
      busy = false;
    }
  };
  dialog.showModal();
  return new Promise(resolve=>{
    dialog.onclose=()=>{
      controller.abort();
      dialog.remove();
      resolve(result);
    };
  });
}
