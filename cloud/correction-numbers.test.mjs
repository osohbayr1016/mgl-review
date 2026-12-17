import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker from './worker.mjs';
import { fixture, doc, revision, issue } from './layer-fixture.mjs';

test('legacy and simultaneous assignments share stable numbers across sheets and revisions',async t=>{
  const {request,sqlite}=await fixture(worker);
  t.after(()=>sqlite.close());
  const base='documents/'+doc;
  const json=async(...args)=>{
    const result=await request(...args);
    assert.equal(result.status,200,await result.clone().text());
    return result.json();
  };
  const number=item=>item.correction_number;
  assert.equal(number(await json('issues/'+issue)),1);
  const shape={kind:'pin',points:[{x:.4,y:.5}]};
  const body={revision,page:1,shape,instruction:'Verify clearance',assignee:'peer',correction_number:99};
  const assign=(extra={})=>json(base+'/issues','owner','POST',{...body,...extra});
  const standalone=await json(base+'/markups','peer','POST',{revision,page:1,shape});
  assert.equal(number(standalone),undefined);
  const pair=await Promise.all([assign(),assign()]);
  assert.deepEqual(pair.map(number).sort(),[2,3]);
  const last=pair.find(i=>number(i)===3);
  await json('issues/'+last.id+'/markup','owner','DELETE',{version:0});
  const next='e'.repeat(32);
  sqlite.exec(`INSERT INTO assets VALUES('v2.pdf','owner',100,1,'2026-12-14');
    INSERT INTO revisions VALUES('${next}','${doc}','owner','v2.pdf','hash',2,'2026-12-14');`);
  const fourth=await assign({revision:next,page:2});
  assert.equal(number(fourth),4);
  assert.deepEqual((await json(base+'/issues','peer')).map(number),[1,2,4]);
  assert.deepEqual((await json(base+'/issue-delta?id='+fourth.id,'peer')).map(number),[4]);
  assert.equal(number((await json('my-work','peer')).find(i=>i.id===fourth.id)),4);
  assert.equal(number((await json('notifications?details=1','peer')).find(i=>i.issue_id===fourth.id)),4);
  assert.equal(number(await json('issues/'+fourth.id+'/transition','peer','POST',{version:0,target:'in_progress'})),4);
});
