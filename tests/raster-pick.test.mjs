import test from 'node:test';
import assert from 'node:assert/strict';
import {traceInk} from '../web/raster-pick.mjs';

const width=513, center=256;
function sample(draw) {
  const pixels=new Uint8Array(width*width).fill(255);
  draw((x,y,gray=20)=>{pixels[(center+y)*width+center+x]=gray;});
  return pixels;
}

test('Uniform areas and a lone image boundary do not invent a line',()=>{
  for(const level of [255,120,0]) assert.equal(traceInk(new Uint8Array(width*width).fill(level),width,8),undefined);
  const edge=sample(pixel=>{
    for(let x=-200;x<=0;x++) for(let y=-200;y<200;y++)pixel(x,y);
  });
  assert.equal(traceInk(edge,width,8),undefined);
});

test('An oblique image line stays on the ink and respects click tolerance',()=>{
  const diagonal=sample(pixel=>{
    for(let x=-120;x<=90;x++)pixel(x,x+6,105);
  });
  assert.equal(traceInk(diagonal,width,2),undefined);
  const hit=traceInk(diagonal,width,8);
  assert.equal(hit.label,'Image line');
  const [x1,y1,x2,y2]=hit.d.match(/-?[\d.]+/g).map(Number);
  assert(Math.abs(y1-x1-6)<2 && Math.abs(y2-x2-6)<2);
  assert(x1<150 && x2>330);
});

test('A short symbol selects its connected ink and ignores unrelated marks',()=>{
  const symbol=sample(pixel=>{
    for(let i=-4;i<=4;i++){pixel(i,0);pixel(0,i);pixel(20,i);}
  });
  const hit=traceInk(symbol,width,5);
  assert.equal(hit.label,'Image detail');
  assert.equal(hit.d.split('M').length,10);
  assert(!hit.d.includes('M276 '));
});
