import test from 'node:test';
import assert from 'node:assert/strict';
import {captureFile,encodeRows,sameTarget} from '../web/revit-sync.mjs';
import {changedPixels,previousCorrections,matchSheet} from '../web/revision-check.mjs';

test('Smart Sync sends only the desktop projection and escapes separators',()=>{
  const revit={model:'a'.repeat(64),element:'ee',view:'vv'};
  const row={id:'f'.repeat(32),version:5,page:3,correction_number:1,status:'in_progress',mine:1,unlinked:0,
    title:'Зураг | 01',instruction:'Хаалга\nхөдөлгөх',revit,comments:['private text']};
  const [a,b]=encodeRows([row,{...row,revit:null}]).split('\n');
  const data=a.split('|');
  assert.equal(data.length,12);
  assert.equal(Buffer.from(data[7],'base64').toString(),row.title);
  assert.equal(Buffer.from(data[8],'base64').toString(),row.instruction);
  assert.equal(b.endsWith('|||'),true);
  assert(!a.includes('private'));
  assert(sameTarget(revit,{...revit}));
  for(const field of ['view','model','element'])assert(!sameTarget(revit,{...revit,[field]:'x'}));
  assert(!sameTarget(null,null));
  assert.throws(()=>captureFile('YQ=='));
  assert.throws(()=>captureFile(btoa('<svg>'+'.'.repeat(50))));
  assert.equal(captureFile('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=').type,'image/png');
});
test('match unique sheet codes after reorder, with explicit fallbacks for uncertain matches',()=>{
  const pdf=(...codes)=>({total_pages:codes.length,sheet_names:Object.fromEntries(codes.map((number,i)=>[i+1,{number}]))});
  const old=pdf('A102','a101',null);
  assert.deepEqual(matchSheet(old,pdf('A101','A102'),1),{page:2,kind:'code'});
  assert.deepEqual(matchSheet(old,pdf('A101'),2),{page:1,kind:'code'});
  assert.deepEqual(matchSheet(old,pdf('A102'),2),{kind:'missing'});
  assert.deepEqual(matchSheet(old,pdf('A102','A102'),1),{kind:'ambiguous'});
  assert.deepEqual(matchSheet(pdf('A102','A102'),old,1),{kind:'ambiguous'});
  assert.deepEqual(matchSheet(old,pdf('A102','A101'),3),{kind:'missing'});
  assert.deepEqual(matchSheet(old,old,3),{page:3,kind:'position'});
});
test('revision checks cover earlier active and approved corrections only, without changing status',()=>{
  const issues=['open','approved','markup','open','open','open'].map((status,i)=>Object.freeze({
    status,revision_id:['a','b','b','c','d','a'][i],correction_number:i+1,deleted_at:i===5?'now':null
  }));
  const revisions=['d','c','b','a'].map(id=>({id}));
  assert.deepEqual(previousCorrections(revisions,issues,'c'),issues.slice(0,2));
  assert.deepEqual(previousCorrections(revisions,issues,'missing'),[]);
  assert.equal(changedPixels([10,20,30,255],[11,20,30,255]),0);
  assert.equal(changedPixels([10,20,30,255],[11,52,30,255]),1);
});
