import {test} from 'node:test';
import assert from 'node:assert/strict';
import {names,checkedShape,checkedTaskShape,limits,markComment} from '../web/markup-model.mjs';
import {manipulate,world,moveVertex,dragItems,duplicate,selectedIds,vertexChange} from '../web/markup-geometry.mjs';
import {arcPath,splinePath} from '../web/markup-svg.mjs';

const page={width:1000,height:500};
const p=(x,y)=>({x,y});
const item=(id,kind,...points)=>({id,shape:{kind,points},instruction:id});
const a=item('a','rect',p(.2,.2),p(.4,.4));
const b=item('b','rect',p(.3,.3),p(.5,.5));
const line=item('c','line',p(.1,.25),p(.6,.25));
const run=(items,command,value,index)=>manipulate(items,items.map(i=>i.id),command,page,{value,index});
const first=async(...args)=>(await run(...args)).items[0].shape;
const close=(a,b)=>assert(Math.abs(a-b)<1e-5, [a,b].join(' != '));

test('Every tool round trips and rejects too few control points',()=>{
  for(const kind of Object.keys(names)){
    const points=Array.from({length:limits(kind)[0]},(_,i)=>p(.2+i/10,.2+i/10));
    const shape={kind,points,locked:false,angle:45,flip:true,label:'Тэмдэг'};
    if(kind==='region')shape.sheet=2;
    if(kind==='hyperlink')shape.url='https://example.org/';
    if(kind==='brush')shape.pressure=[.25,.8];
    if(kind==='dimension')shape.scale=25;
    assert.deepEqual(checkedShape(shape,2),shape);
    const task={...shape,note:'Тусдаа тайлбар',additional:[]};
    assert.deepEqual(checkedTaskShape(task,2),task);
    assert.throws(()=>checkedShape({...shape,points:points.slice(1)}));
  }
});
test('Individual notes survive tool changes and do not replace drawing text',async()=>{
  const note='Ханын уулзвар\nХэмжээг шалгах';
  const marked={...line,shape:{...line.shape,points:[p(.1,.1),p(.6,.6)],note}};
  const cloud=await first([marked],'convert','cloud');
  assert.equal(cloud.note,note);
  assert.equal(markComment(cloud,'Task',0),note);
  assert.equal(markComment({...cloud,note:undefined,label:'Previous label'},'Task',1),'Previous label');
  assert.equal(markComment({...cloud,note:undefined},'Task',1),'');
  assert.equal(markComment({...cloud,kind:'text'},'Task',0),'Task');
  assert.equal((await first([marked],'insert')).note,note);
  assert.equal((await first([marked],'split')).note,note);
  assert.throws(()=>checkedTaskShape({...cloud,note:'а'.repeat(1001),additional:[]}));
});
test('Destination, pressure, scale, rotation, coordinate and ring bounds',()=>{
  const points=line.shape.points;
  for(const url of ['javascript:alert(1)','data:image/png;base64,','https://x:y@test.com','//example.org','https:// test','https://x\\y']){
    assert.throws(()=>checkedShape({kind:'hyperlink',points,url}));
  }
  for(const shape of [{kind:'region',sheet:3},{kind:'region',sheet:0},{kind:'brush',pressure:[0,2]},
    {kind:'brush',pressure:[0]},{kind:'dimension',scale:0},{kind:'line',angle:Infinity},
    {kind:'polygon',points:[...points,p(.4,.4)],rings:[-3]},{kind:'line',points:[p(NaN,0),p(1,1)]}]){
    assert.throws(()=>checkedShape({points,...shape},2));
  }
});
test('Union, subtraction and intersection preserve real boundaries, disjoint components and holes',async()=>{
  const union=await first([a,b],'union');
  assert.equal(union.points.length,8);
  const hole=await first([a,item('d','rect',p(.25,.25),p(.35,.35))],'subtract');
  assert.deepEqual(checkedShape(hole).rings,[4,-4]);
  assert.deepEqual((await first([a,b],'intersect')).points,[p(.3,.3),p(.4,.3),p(.4,.4),p(.3,.4)]);
  const disjoint=item('e','rect',p(.7,.3),p(.9,.5));
  assert.deepEqual((await first([a,disjoint],'union')).rings,[4,4]);
  await assert.rejects(first([a,disjoint],'intersect'),/Empty result/);
  assert.deepEqual(vertexChange(hole,5,true,page).rings,[4,-5]);
});
test('Trim and extend use the cutting edge and preserve the second draft',async()=>{
  const cut=item('s','line',p(.5,.1),p(.5,.7));
  const trim=await run([line,cut],'trim');
  assert.deepEqual(trim.items[0].shape.points,[p(.1,.25),p(.5,.25)]);
  assert.equal(trim.items[1],cut);
  const far=item('e','line',p(.8,0),p(.8,1));
  assert.deepEqual((await first([line,far],'extend')).points[1],p(.8,.25));
  await assert.rejects(first([line,far],'trim'));
});
test('Parallel offset uses page units, not normalized lengths. Split and join share endpoints',async()=>{
  const offset=await run([line],'offset',20);
  assert.deepEqual(offset.items[1].shape.points,[p(.1,.29),p(.6,.29)]);
  const split=await run([line],'split');
  assert.equal(split.items.length,2);
  assert.deepEqual((await first(split.items,'join')).points,[p(.1,.25),p(.35,.25),p(.6,.25)]);
  const path=item('p','polyline',p(.2,.2),p(.4,.2),p(.4,.5));
  assert.deepEqual((await run([path],'offset',10)).items[1].shape.points[1],p(.39,.22));
});
test('Groups move and copy together, including lock, change order and selection by kind',async()=>{
  const grouped=await run([a,b],'group');
  assert.deepEqual(selectedIds(grouped.items,['a']),['a','b']);
  const copies=duplicate(grouped.items);
  assert.notEqual(copies[0].group,grouped.items[0].group);
  assert.equal(copies[0].group,copies[1].group);
  assert.deepEqual(dragItems(grouped.items,p(-450,0),page).map(i=>i.shape.points[0].x),[0,.1]);
  const lock=await run(grouped.items,'lock');
  await assert.rejects(run(lock.items,'flipX'),/Unlock/);
  assert.equal((await first(lock.items,'unlock')).locked,false);
  assert.equal((await run(grouped.items,'ungroup')).items[0].group,undefined);
  assert.deepEqual((await manipulate([a,line,b],['a'],'similar',page)).ids,['a','b']);
  assert.deepEqual((await manipulate([a,line,b],['a'],'forward',page)).items,[line,a,b]);
  assert.deepEqual((await manipulate([a,line,b],['b'],'backward',page)).items,[a,b,line]);
});
test('Align, distribute and rotate in physical space on a non-square sheet',async()=>{
  const c=item('e','rect',p(.6,.2),p(.8,.4));
  assert.equal((await run([a,b],'left')).items[1].shape.points[0].x,.2);
  assert.equal((await run([a,b,c],'spaceX')).items[1].shape.points[0].x,.4);
  const rect=await first([a],'rotate',90);
  const pts=world(rect,page,true);
  close(pts[0].x,350);close(pts[0].y,50);
  const moved=world(moveVertex(rect,0,p(360,60),page),page);
  close(moved[0].x,360);close(moved[0].y,60);close(moved[1].x,250);close(moved[1].y,250);
  assert.deepEqual((await first([line],'flipX')).points,line.shape.points.toReversed());
  assert.equal((await run([line],'mirror')).items.length,2);
  await assert.rejects(run([line],'rotate',90),/leave the sheet/);
});
test('Cubic interpolation, circular arcs, conversion and pressure point edits',async()=>{
  close(parseFloat(arcPath([p(0,0),p(1,1),p(2,0)]).split('A')[1]),1);
  assert.equal(splinePath([p(0,0),p(1,1),p(2,0)]).split(' C').length,3);
  assert.equal((await first([a],'convert','polygon')).points.length,4);
  const brush={...line.shape,kind:'brush',pressure:[.2,.8]};
  const inserted=vertexChange(brush,0,true,page);
  assert.deepEqual(inserted.pressure,[.2,.5,.8]);
  assert.deepEqual(vertexChange(inserted,1,false,page).pressure,brush.pressure);
});
