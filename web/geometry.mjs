export function forward(x,y,w,h,r){switch(r){case 90:return [h-y,x];case 180:return [w-x,h-y];case 270:return [y,w-x];default:return [x,y];}}
export function inverse(x,y,w,h,r){switch(r){case 90:return [y,h-x];case 180:return [w-x,h-y];case 270:return [w-y,x];default:return [x,y];}}
export function dimensions(w,h,r){return r%180?[h,w]:[w,h];}

// Each step ends at a point on the source or destination sheet. Keep even
// the longest trip bounded, with a separate close-up after the scroll.
export function markupSteps(start, end, fit, pages) {
  if (!pages) return [{ point: 'mark', zoom: end, ms: 320 }];
  const overview = Math.max(.05, Math.min(start, fit, end));
  const steps = [];
  if (overview < start * .98) steps.push({ point: 'source', zoom: overview, ms: 150 });
  steps.push({ point: 'sheet', zoom: overview, ms: Math.min(380, 220 + 45 * Math.log2(pages)) });
  steps.push({ point: 'mark', zoom: end, ms: 260 });
  return steps;
}

export function markupFrame(start, step, elapsed) {
  const t = Math.min(1, Math.max(0, elapsed / step.ms));
  const progress = t * t * (3 - 2 * t);
  return { zoom: t === 1 ? step.zoom : start * (step.zoom / start) ** progress, progress };
}
export function pageBounds(rect,w,h,r){const p=[[rect.left,rect.top],[rect.right,rect.top],[rect.left,rect.bottom],[rect.right,rect.bottom]].map(([x,y])=>inverse(x,y,w,h,r));return {left:Math.max(0,Math.min(...p.map(p=>p[0]))),right:Math.min(w,Math.max(...p.map(p=>p[0]))),top:Math.max(0,Math.min(...p.map(p=>p[1]))),bottom:Math.min(h,Math.max(...p.map(p=>p[1])))};}

// Distances use physical page axes, not normalized coordinate distance.
export function pageDistance(a,b,w,h){const d=Math.hypot((a.x-b.x)*w,(a.y-b.y)*h);if(!Number.isFinite(d)||d<=0)throw Error('Choose two distinct points');return d;}
export function calibratedDistance(a,b,w,h,factor){if(!Number.isFinite(factor)||factor<=0)throw Error('Calibrate the sheet first');return pageDistance(a,b,w,h)*factor;}
export function viewportTiles(level, bounds, zoom, tileSize, margin = 0) {
  const step = tileSize * zoom / level.scale;
  const x0 = Math.max(0, Math.floor(bounds.left / step) - margin);
  const x1 = Math.min(level.cols, Math.ceil(bounds.right / step) + margin);
  const y0 = Math.max(0, Math.floor(bounds.top / step) - margin);
  const y1 = Math.min(level.rows, Math.ceil(bounds.bottom / step) + margin);
  const width = Math.max(0, Math.min(level.width, x1 * tileSize) - x0 * tileSize);
  const height = Math.max(0, Math.min(level.height, y1 * tileSize) - y0 * tileSize);
  return { x0, x1, y0, y1, bytes: width * height * 4 };
}

export function viewportDetail(levels, desired, bounds, zoom, tileSize, bytes) {
  let index = levels.findIndex(level => level.scale >= desired);
  if (index < 0) index = levels.length - 1;
  while (index > 0 && viewportTiles(levels[index], bounds, zoom, tileSize).bytes > bytes) index--;
  return levels[index];
}

export function viewportRasterLevel(levels, desired, bounds, zoom, tileSize, bytes, width, height) {
  const base = viewportDetail(levels, desired, bounds, zoom, tileSize, bytes);
  // Fill the gaps between the regular pyramid levels with one reusable intermediate scale.
  const index = levels.indexOf(base);
  const lower = base.scale >= desired ? levels[index - 1] : base;
  const upper = base.scale >= desired ? base : levels[index + 1];
  if (!lower || !upper) return base;
  const scale = Math.sqrt(lower.scale * upper.scale);
  if (scale < desired && base.scale >= desired) return base;
  const w = Math.ceil(width * scale), h = Math.ceil(height * scale);
  const finer = { id: 100 + lower.id, scale, width: w, height: h,
    cols: Math.ceil(w / tileSize), rows: Math.ceil(h / tileSize) };
  return viewportTiles(finer, bounds, zoom, tileSize).bytes <= bytes ? finer : base;
}
