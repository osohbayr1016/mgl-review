import test from 'node:test';
import assert from 'node:assert/strict';
import {pointMM,lengthMM,scaleLabel,scaleFields,distanceText,snappedPoint,parseSheets,
  viewport,withViewport,dimensionFields,scaleStore,nearestTick,tickReference} from '../web/page-scale.mjs';
import {checkedShape} from '../web/markup-model.mjs';
import {convert} from '../web/markup-geometry.mjs';

const page={width:720,height:360};
const a={x:.1,y:.2},b={x:.2,y:.2};
const standard=scaleFields(100*pointMM);

test('metric, imperial, fractional and enlarged scales use paper points',()=>{
  assert.equal(distanceText(72,0,standard),'2540.0 mm');
  assert.equal(distanceText(72,0,dimensionFields(standard,a,b,3)),'7620.0 mm');
  assert.equal(scaleLabel(standard),'1:100');
  assert.equal(scaleLabel({scale:pointMM/2}),'2:1');
  assert(Math.abs(lengthMM('1 1/2','ft')-457.2)<1e-10);
  const scale=pointMM*lengthMM('1','ft')/lengthMM('1/4','in');
  assert.equal(distanceText(18,0,{scale,unit:'ft',precision:3}),'1.000 ft');
  for(const v of ['','1/0','1 2','-1','Infinity','0','4ft','1:50'])assert.throws(()=>lengthMM(v,'mm'));
  for(const v of [0,-1,Infinity,NaN,1e13])assert.throws(()=>scaleFields(v));
});

test('two-axis dimensions use page axes after markup turns and reflections',()=>{
  const s={scale:10,scaleY:20,unit:'cm',precision:2};
  assert.equal(distanceText(3,2,s),'5.00 cm');
  assert.equal(distanceText(3,0,{...s,angle:90}),'6.00 cm');
  assert.equal(distanceText(1,1,{...s,angle:45,flip:true}),'1.41 cm');
  assert.equal(distanceText(3,4,{}),'5.0 PDF pt (uncalibrated)');
  const shape={kind:'dimension',points:[a,b],...s};
  assert.deepEqual(checkedShape(shape),shape);
  for(const bad of [{precision:-1},{precision:7},{precision:1.5},{unit:'px'},{scaleY:0},{scale:undefined}])
    assert.throws(()=>checkedShape({...shape,...bad}));
});

test('sheet ranges are validated before applying',()=>{
  const pages=Array(6);
  assert.deepEqual(parseSheets('1–3, 3, 5 - 6',pages),[1,2,3,5,6]);
  for(const value of ['','0','7','1-5,','5-4','1-99999999999','1.2','-2','1,,3'])
    assert.throws(()=>parseSheets(value,pages));
});

test('snapping operates in paper space and stays inside the page',()=>{
  const start={x:0,y:.6};
  const p=snappedPoint(start,{x:.12,y:.36},page);
  assert(Math.abs(p.x*page.width-(start.y-p.y)*page.height)<1e-8);
  assert.deepEqual(snappedPoint({x:1,y:0},{x:.99,y:1},page),{x:1,y:1});
});

test('1:200 preserves the projected distance when the cursor drifts across an axis',()=>{
  const paper={width:420/pointMM,height:297/pointMM},start={x:.2,y:.3};
  const scale=scaleFields(200*pointMM);
  for(const [x,y] of [[15,4],[-15,4],[4,15],[4,-15]]){
    const end=snappedPoint(start,{x:start.x+x/420,y:start.y+y/297},paper);
    assert.equal(distanceText((end.x-start.x)*paper.width,(end.y-start.y)*paper.height,scale),'3000.0 mm');
  }
  assert.equal(distanceText(36.75/pointMM,0,scale),'7350.0 mm');
});

test('resized drawing references need two distinct matching endpoints, in either order',()=>{
  const c={x:.3,y:.2},ab={a,b,mm:7200},bc={a:{...b},b:c,mm:6800};
  const refs=[ab,bc],near={x:a.x-.003,y:a.y+.002};
  assert.equal(nearestTick(near,refs,page,5),a);
  assert.equal(nearestTick(near,refs,page,1),undefined);
  assert.equal(tickReference(near,b,refs,page,5),ab);
  assert.equal(tickReference(c,b,refs,page,5),bc);
  assert.equal(tickReference(a,c,refs,page,5),undefined);
  assert.equal(tickReference(a,near,refs,page,5),undefined);
  assert.equal(tickReference(a,b,[ab,{...ab,mm:7120}],page,5),undefined);
});

test('detail views keep their own scale, reject overlaps and mixed endpoints',()=>{
  const area=viewport({x:.3,y:.4},{x:.05,y:.1},'Section',50*pointMM);
  const s=withViewport(standard,area);
  assert.throws(()=>withViewport(s,area));
  assert.throws(()=>dimensionFields(s,a,{x:.8,y:.9}));
  assert.equal(dimensionFields(s,a,b).scale,50*pointMM);
  const line={kind:'line',points:[a,b]};
  const shape=convert(line,'dimension',page,([p,q])=>dimensionFields(s,p,q));
  assert.equal(shape.scale,area.scale);
  assert(!('left' in shape));
  assert.equal(dimensionFields(s,{x:.8,y:.9},{x:.8,y:.7}).scale,standard.scale);
});

test('legacy factors, clears, ranges, revision isolation, blocked storage and presets',()=>{
  const data=new Map([['mgl-review:scale:u:r:1','25'],['mgl-review:scale:u:r:2','-1']]);
  const storage=()=>({getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v)});
  const read=()=>scaleStore('u','r',storage);
  const store=read();
  const secondTab=read();
  assert.deepEqual(store.get(1),scaleFields(25));
  assert.equal(store.get(2),undefined);
  store.presets.push(standard);
  assert(store.savePresets());
  const detail=viewport(a,{x:.4,y:.8},'D',12);
  store.save([1],withViewport(standard,detail));
  store.save([1,3],scaleFields(50));
  assert.equal(read().get(1).areas.length,1);
  assert.equal(read().get(3).areas.length,0);
  assert.equal(read().get(3).scale,50);
  secondTab.save([2],scaleFields(12));
  assert.equal(read().get(3).scale,50);
  store.save([1],null);
  assert.equal(read().get(2).scale,12);
  assert(!read().get(1));
  assert(!scaleStore('u','r2',storage).get(3));
  assert.deepEqual(scaleStore('u','r2',storage).presets,[standard]);
  assert.deepEqual(scaleStore('u2','r',storage).presets,[]);
  const blocked=scaleStore('u','r',()=>{throw Error('blocked');});
  assert.equal(blocked.save([2],standard),false);
  assert.equal(blocked.get(2).scale,standard.scale);
});
