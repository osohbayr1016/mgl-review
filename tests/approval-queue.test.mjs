import test from 'node:test';
import assert from 'node:assert/strict';
import {pendingReviews,completionNote,reviewRegion} from '../web/approval-queue.mjs';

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
