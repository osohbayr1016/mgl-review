import assert from 'node:assert/strict';
import {test} from 'node:test';
import worker from './worker.mjs';
import {fixture,doc,revision} from './layer-fixture.mjs';

const points=[{x:.1,y:.2},{x:.5,y:.7}];
const pin={kind:'pin',points:points.slice(0,1)};
const shape={kind:'cloud',points,note:'Хана',additional:[{...pin,label:'😠',note:'Засах'},
  {kind:'arrow',points,note:'Хаалга\n900 мм'},{kind:'region',points,sheet:1}]};
const body={revision,page:1,shape,instruction:'Хаалгыг засах',assignee:'peer',priority:'high'};
const path='documents/'+doc+'/issues';

test('creator can remove one open task mark even when the owner is the reviewer',async t=>{
  const {request,sqlite}=await fixture(worker);
  t.after(()=>sqlite.close());
  sqlite.exec(`UPDATE revisions SET pages=3;
    INSERT INTO members VALUES('${doc}','other');
    UPDATE accounts SET role='employee' WHERE id='other';`);
  const task={...pin,page:1,note:'First',additional:[
    {...pin,page:3,note:'Keep 3'},{...pin,note:'Keep 1'},{...pin,page:2,note:'Remove this'}]};
  const saved=await (await request(path,'other','POST',{...body,shape:task,due:'2027-02-01'})).json();
  assert.equal(saved.reviewer,'owner');
  const route='issues/'+saved.id;
  const remove=(actor,version,index)=>request(route+'/task-mark',actor,'DELETE',{version,index,instruction:'Changed',assignee:'other'});
  const withdraw=(actor,version)=>request(route+'/markup',actor,'DELETE',{version});
  assert.equal((await remove('peer',0,1)).status,403);
  assert.equal((await withdraw('peer',0)).status,403);
  for(const index of [null,'1',false,-1,4,1.5,undefined])assert.equal((await remove('other',0,index)).status,400);
  const changed=await (await remove('other',0,0)).json();
  assert.equal(changed.id,saved.id);
  assert.equal(changed.correction_number,saved.correction_number);
  assert.equal(changed.page,3);
  assert.deepEqual([changed.instruction,changed.assignee,changed.priority,changed.due],[body.instruction,'peer','high','2027-02-01']);
  assert.deepEqual(changed.shape.additional.map(p=>p.page),[1,2]);
  assert.deepEqual(changed.history.at(-1).previous.shape,task);
  assert.equal((await remove('other',0,1)).status,409);
  assert.equal((await withdraw('other',0)).status,409);
  assert.equal((await remove('owner',1,2)).status,200);
  const last=await (await remove('other',2,0)).json();
  assert.equal(last.shape.note,'Keep 1');
  assert.deepEqual(last.shape.additional,[]);
  assert.equal((await remove('other',3,0)).status,400);
  assert.equal((await withdraw('other',3)).status,200);
  assert.equal((await request(route,'peer')).status,404);
  assert.equal((await request(path,'peer')).status,200);
  const next=await (await request(path,'other','POST',body)).json();
  const nextPath='issues/'+next.id;
  assert.equal((await request(nextPath+'/transition','peer','POST',{version:0,target:'in_progress'})).status,200);
  for(const endpoint of ['markup','task-mark']){
    assert.equal((await request(nextPath+'/'+endpoint,'other','DELETE',{version:1,index:0})).status,403);
  }
  assert.equal((await request(nextPath+'/task-mark','owner','DELETE',{version:1,index:0})).status,409);
});

test('one assignment, number, notification, version and transition for all task marks',async t=>{
  const {request,sqlite}=await fixture(worker);
  t.after(()=>sqlite.close());
  async function json(...args){
    const res=await request(...args);
    assert.equal(res.status,200,await res.clone().text());
    return res.json();
  }
  const issue=await json(path,'owner','POST',body);
  assert.equal(issue.correction_number,2);
  assert.deepEqual(issue.shape,shape);
  assert.deepEqual(issue.anchor,points[0]);
  for(const route of ['my-work','notifications?details=1']){
    const entries=await json(route,'peer');
    assert.equal(entries.filter(row=>(row.issue_id??row.id)===issue.id).length,1);
  }
  assert.equal((await json(path,'peer')).length,2); // fixture has one earlier issue
  const edit='issues/'+issue.id+'/markup';
  const changes={instruction:'Updated',shape:{...pin,additional:[shape.additional[1]]},version:0};
  assert.equal((await request(edit,'other','PATCH',changes)).status,404);
  for(const invalid of [pin,{...pin,additional:[{kind:'region',points,sheet:2}]}]){
    assert.equal((await request(edit,'peer','PATCH',{...changes,shape:invalid})).status,400);
  }
  const saved=await json(edit,'peer','PATCH',changes);
  assert.equal(saved.version,1);
  assert.equal(saved.priority,'high');
  assert.deepEqual(saved.shape,changes.shape);
  assert.deepEqual(saved.history.at(-1).previous.shape,shape);
  assert.equal((await request(edit,'owner','PATCH',changes)).status,409);
  const [delta]=await json('documents/'+doc+'/issue-delta?id='+issue.id,'peer');
  assert.deepEqual(delta.shape,changes.shape);
  const started=await json('issues/'+issue.id+'/transition','peer','POST',{version:1,target:'in_progress'});
  assert.equal(started.status,'in_progress');
  assert.deepEqual(started.shape,changes.shape);
});

test('invalid task members fail the whole creation before any assignment',async t=>{
  const {request,sqlite}=await fixture(worker);
  t.after(()=>sqlite.close());
  for(const additional of [null,{},[null],[shape],[{...pin,points:[{x:2,y:.2}]}],
    [{kind:'region',sheet:2,points}],[{kind:'image',points,image:'other'}],Array(500).fill(pin),
    ...[false,42,{},null,'a'.repeat(1001)].map(note=>[{...pin,note}]),
    ...[0,-1,1.5,'1',2,null,false].map(page=>[{...pin,page}])]){
    const result=await request(path,'owner','POST',{...body,shape:{...pin,additional}});
    assert.equal(result.status,400);
  }
  assert.equal((await request(path,'owner','POST',{...body,assignee:'owner'})).status,400);
  assert.equal((await request('documents/'+doc+'/markups','owner','POST',{revision,page:1,shape})).status,400);
  assert.equal(sqlite.prepare('SELECT count(*) n FROM issues').get().n,1);
  assert.equal((await request(path,'owner','POST',{...body,shape:{...pin,additional:Array(499).fill(pin)}})).status,200);
});

test('PDF task counts are scoped to one revision and editing can move the primary mark',async t=>{
  const {request,sqlite}=await fixture(worker);
  t.after(()=>sqlite.close());
  sqlite.exec('UPDATE revisions SET pages=5');
  const shape={...pin,page:1,additional:[1,2,3,4,4,4,4,4,5].map(page=>({...pin,page}))};
  assert.equal((await request(path,'owner','POST',{...body,page:2,shape})).status,400);
  const saved=await (await request(path,'owner','POST',{...body,shape})).json();
  assert.deepEqual(saved.shape,shape);
  for(const route of ['my-work','notifications?details=1']){
    const rows=await (await request(route,'peer')).json();
    const matches=rows.filter(row=>(row.issue_id??row.id)===saved.id);
    assert.equal(matches.length,1);
    assert.deepEqual(matches[0].sheet_counts,{1:2,2:1,3:1,4:5,5:1});
  }
  const edit=shape=>request('issues/'+saved.id+'/markup','peer','PATCH',{shape,version:0,instruction:'Move'});
  assert.equal((await edit({...pin,additional:[]})).status,400);
  assert.equal((await edit({...pin,page:6,additional:[]})).status,400);
  const result=await (await edit({...pin,page:4,additional:[]})).json();
  assert.equal(result.page,4);
  assert.equal(result.version,1);
  assert.equal(result.correction_number,saved.correction_number);
});
