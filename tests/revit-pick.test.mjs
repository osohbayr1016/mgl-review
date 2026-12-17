import {test} from 'node:test';
import assert from 'node:assert/strict';
import {locateCommand,matchRevitSheet,readSheets} from '../web/revit-pick.mjs';

const model='f'.repeat(64), sheet='00000001-2222-3333-4444-555555555555-12345678';
test('Paper point uses millionths of full sheet and includes the unrotated aspect',()=>{
  const page={width:900,height:600};
  assert.equal(locateCommand(model,sheet,{x:.3456789,y:1},page),'locate|'+model+'|'+sheet+'|345679|1000000|150000');
  for(const value of [Infinity,-.1,1.1,NaN])assert.throws(()=>locateCommand(model,sheet,{x:value,y:.25},page));
  assert.throws(()=>locateCommand(model,sheet+'|bad',{x:.5,y:0},page));
});
test('Only well-formed model and sheet IDs can be offered for navigation',()=>{
  const valid='sheets|'+model+'\n'+sheet+'|A-01|Plan|1';
  assert.deepEqual(readSheets(47824,valid+'\nfile:///invalid|A|B|1'),
    [{port:47824,model,id:sheet,number:'A-01',name:'Plan',active:true}]);
  assert.deepEqual(readSheets(47824,'no-model'),[]);
  assert.deepEqual(readSheets(47824,valid.replace(model,'x')),[]);
  const upper=sheet.slice(0,-8)+'ABCD1234';
  assert.equal(readSheets(47824,valid.replace(sheet,upper))[0].id,upper.toLowerCase());
});

const roof={port:47824,model,id:sheet,number:'A-101',name:'Roof Plan',active:false};
const plan={...roof,id:sheet.slice(0,-1)+'9',number:'A-102',name:'Floor Plan',active:true};
test('A kitchen sheet opens by its own drawing label, never by a room name alone',()=>{
  const kitchen={...roof,number:'БА-07',name:'Гал тогоо'};
  const names={6:{number:'ба.07',title:' ГАЛ  ТОГОО '}};
  assert.equal(matchRevitSheet(names,6,[plan,kitchen]).sheet,kitchen);
  assert.equal(matchRevitSheet({6:{title:'Гал тогоо'}},6,[plan,kitchen]).kind,'unnamed');
  assert.equal(matchRevitSheet(names,6,[{...kitchen,name:'Өрөө'}]).kind,'conflict');
});
test('Match the clicked page by its full drawing number, independently of order or active view',()=>{
  for (const number of ['A-101','a.101','Ａ１０１','A – 1 01']) {
    const names={1:{number:plan.number},9:{number,title:' ROOF   plan '}};
    assert.deepEqual(matchRevitSheet(names,9,[plan,roof]),{kind:'matched',sheet:roof});
  }
  const mn={...roof,number:'БА-103',name:'1-р давхрын байгуулалт'};
  assert.equal(matchRevitSheet({2:{number:'ба‑103',title:'1–Р ДАВХРЫН БАЙГУУЛАЛТ'}},2,[mn]).sheet,mn);
  assert.equal(matchRevitSheet({2:{number:'A-102'}},2,[roof,plan]).sheet,plan);
});
test('Sheet codes preserve numeric punctuation, leading zeros, scripts and suffixes',()=>{
  for (const number of ['A-0101','A-101A','A-10.1','A1-01','А-101','101']) {
    assert.deepEqual(matchRevitSheet({1:{number,title:roof.name}},1,[roof]),{kind:'missing'},number);
  }
  const sub={...roof,number:'A-101.1'};
  assert.equal(matchRevitSheet({1:{number:'A101.1'}},1,[sub,roof]).sheet,sub);
});
test('An ordinal, a sole Revit sheet or an active view is never evidence of a match',()=>{
  const numbered={...plan,number:'1'};
  for (const names of [undefined,{}, {1:{title:plan.name}}, {1:{number:' '}}, {2:{number:'1'}}])
    assert.deepEqual(matchRevitSheet(names,1,[numbered]),{kind:'unnamed'});
  assert.equal(matchRevitSheet({1:{number:'1'}},1,[numbered]).sheet,numbered);
});
test('Require manual selection for duplicate PDF or Revit codes, different titles and multiple projects',()=>{
  const label={number:'A101',title:roof.name};
  assert.deepEqual(matchRevitSheet({1:label,2:{number:'a.101'}},1,[roof]),{kind:'duplicate'});
  assert.deepEqual(matchRevitSheet({1:label},1,[roof,{...plan,number:'A101'}]),{kind:'duplicate'});
  assert.deepEqual(matchRevitSheet({1:label},1,[{...roof,name:plan.name}]),{kind:'conflict'});
  for (const other of [{...plan,port:47827},{...plan,model:'b'.repeat(64)}])
    assert.deepEqual(matchRevitSheet({1:label},1,[other,roof]),{kind:'projects'});
});
