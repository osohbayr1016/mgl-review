import test from 'node:test';import assert from 'node:assert/strict';import {forward,inverse,dimensions,pageBounds} from '../web/geometry.mjs';
for(const r of [0,90,180,270])test('rotation '+r,()=>{const w=812.5,h=600.25;for(const p of [[0,0],[w,h],[w*.22,h*.63]]){const q=inverse(...forward(...p,w,h,r),w,h,r);assert.ok(Math.abs(q[0]-p[0])<1e-9&&Math.abs(q[1]-p[1])<1e-9);}const [rw,rh]=dimensions(w,h,r);assert.deepEqual(pageBounds({left:0,top:0,right:rw,bottom:rh},w,h,r),{left:0,right:w,top:0,bottom:h});});

import {pageDistance, calibratedDistance, viewportTiles, viewportDetail, viewportRasterLevel} from '../web/geometry.mjs';
import assert2 from 'node:assert/strict';
test('viewport detail counts edge tiles and lowers scale to fit the backing-store budget', () => {
  const edge = 512;
  const levels = [0.25, 0.5, 1, 2].map(scale => {
    const width = 1300 * scale, height = 900 * scale;
    return { scale, width, height, rows: Math.ceil(height / edge), cols: Math.ceil(width / edge) };
  });
  assert.deepEqual(viewportTiles(levels[2], { left: 1024, top: 512, right: 1300, bottom: 900 }, 1, edge),
    { x0: 2, x1: 3, y0: 1, y1: 2, bytes: 276 * 388 * 4 });
  const viewport = { left: 0, top: 0, right: 1300, bottom: 900 };
  assert.equal(viewportDetail(levels, 2, viewport, 1, edge, 16 * 1024 ** 2), levels[2]);
  assert.equal(viewportDetail(levels, 2, viewport, 1, edge, 24 * 1024 ** 2), levels[3]);
});
test('intermediate raster scale improves wide drawing detail within the same pixel budget', () => {
  const width = 1340, height = 968, tile = 512, zoom = .7, budget = 16 * 1024 ** 2;
  const bounds = { left: 0, top: 0, right: width * zoom, bottom: height * zoom };
  const levels = [.25, .5, 1, 2].map((scale, id) => ({
    id, scale, width: Math.ceil(width * scale), height: Math.ceil(height * scale),
    cols: Math.ceil(width * scale / tile), rows: Math.ceil(height * scale / tile),
  }));
  const level = viewportRasterLevel(levels, 1.4, bounds, zoom, tile, budget, width, height);
  assert.equal(level.scale, Math.SQRT2);
  assert(viewportTiles(level, bounds, zoom, tile).bytes <= budget);
  assert.equal(viewportRasterLevel(levels, 1.4, bounds, zoom, tile, budget / 2, width, height), levels[2]);
});
test('calibrated distances account for non-square page dimensions',()=>{const a={x:.1,y:.1},b={x:.4,y:.5};const d=pageDistance(a,b,1000,500);assert2.ok(Math.abs(d-Math.hypot(300,200))<1e-9);assert2.ok(Math.abs(calibratedDistance(a,b,1000,500,3000/d)-3000)<1e-9);assert2.throws(()=>pageDistance(a,a,1000,500));assert2.throws(()=>calibratedDistance(a,b,1000,500,0));});
