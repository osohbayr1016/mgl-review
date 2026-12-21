import test from 'node:test';
import assert from 'node:assert/strict';
import {pendingReviews,completionNote,reviewRegion} from '../web/approval-queue.mjs';
import {taskSheets,taskShapes,checkedTaskShape} from '../web/markup-model.mjs';

test('approval queue keeps only the signed-in reviewer’s pending assignments in server order',()=>{
  const actor={role:'reviewer',id:'lead'};
  const task={id:3,reviewer:'lead',assignee:'designer',status:'pending_approval'};
  const rows=[task,{...task,assignee:'lead'},{...task,reviewer:'other'},
    {...task,status:'approved'},{...task,deleted_at:'today'},{...task,id:1}];
  assert.deepEqual(pendingReviews(rows,actor).map(i=>i.id),[3,1]);
  assert.deepEqual(pendingReviews(rows,{...actor,role:'employee'}),[]);
});

test('latest evidence-only submission cannot inherit a previous completion note',()=>{
  const history=[{after:'pending_approval',note:'old'},{after:'revision_requested'},
    {after:'pending_approval',note:'new'},{after:'pending_approval',kind:'revit_target'}];
  assert.equal(completionNote({history}),'new');
  history.push({after:'pending_approval',evidence_revision:'new-pdf'});
  assert.equal(completionNote({history}),undefined);
});

test('the crop includes edge pins and rotated markup bounds on a landscape sheet',()=>{
  const page={width:1600,height:800};
  const corner=reviewRegion({kind:'pin',points:[{x:.99,y:.01}]},page);
  assert.equal(corner.left+corner.size,1);
  assert.equal(corner.top,0);
  const box=reviewRegion({kind:'rectangle',angle:90,points:[{x:.3,y:.48},{x:.7,y:.52}]},page);
  assert.equal(box.size,1);
  assert.equal(box.x,.5);
  assert.equal(box.y,.5);
});

test('approval and revision comparisons include every mark on a task',()=>{
  const pin=x=>({kind:'pin',points:[{x,y:.5}]});
  const crop=reviewRegion({...pin(.05),additional:[pin(.95)]},{width:800,height:600});
  assert.equal(crop.size,1);
  assert.equal(crop.x,.5);
  assert.deepEqual(crop.marks,[{x:.05,y:.5},{x:.95,y:.5}]);
});

test('page-local previews preserve legacy marks, links and original task coordinates',()=>{
  const pin=(x,page)=>({kind:'pin',points:[{x,y:.4}],...(page?{page}:{})});
  const region={kind:'region',points:[{x:.6,y:.5},{x:.75,y:.7}],page:2,sheet:1};
  const shape=checkedTaskShape({...pin(.8,5),additional:[pin(.1,2),pin(.9),region]},5);
  const task={page:5,shape,id:'one'};
  const groups=taskSheets(task);
  assert.deepEqual(groups.map(i=>[i.page,i.id,taskShapes(i.shape).length]),[[2,'one',2],[5,'one',2]]);
  assert.equal(groups[0].shape.additional[0].sheet,1);
  assert.deepEqual(groups[0].anchor,{x:.1,y:.4});
  const preview=reviewRegion(groups[1].shape,{width:1200,height:800});
  assert.deepEqual(preview.marks,[{x:.8,y:.4},{x:.9,y:.4}]);
  assert.equal(shape.additional.length,3);
  assert.throws(()=>checkedTaskShape(shape,4),/page/);
});
