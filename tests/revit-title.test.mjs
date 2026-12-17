import {test} from 'node:test';
import assert from 'node:assert/strict';
import {matchRevitSheet} from '../web/revit-pick.mjs';
import {readRevitLabel,titleKey} from '../web/revit-title.mjs';

const viewport={width:1200,height:840,transform:[1,0,0,-1,-20,860]};
const run=(str,x,y,h=14,width=str.length*6)=>({str,width,transform:[h,0,0,h,x+20,860-y]});
const sheet={model:'a'.repeat(64),port:47827,number:'АР+Х301',name:'B3 ЗООРИЙН ДАВХРЫН БАЙГУУЛАЛТ /А БЛОК/'};
const floor={...sheet,number:'АР+Х302',name:'B4 ЗООРИЙН ДАВХРЫН БАЙГУУЛАЛТ /А БЛОК/'};
const project=[floor,sheet];

test('Join a split heading above a scale and distinguish the labelled drawing number from the page index',()=>{
  const labels=readRevitLabel(viewport,[
    run('1',100,16,11),run('М 1 : 100',79,75,11),run('Өрөөний хүснэгт',62,28,8),
    run('ДАВХРЫН БАЙГУУЛАЛТ /A БЛОК/',146,61),run('В3 ЗООРИЙН',80,60),
    run('Зургийн дугаар:',1060,808,6,48),run('АР+Х301',1062,817,8,32),
    run('Хуудас:',1130,808,6),run('АР-011',1130,817,8),
    run(floor.name,75,440,36)
  ]);
  assert.equal(labels.number,sheet.number);
  assert.equal(labels.headings.length,1);
  assert.equal(titleKey(labels.headings[0]),titleKey(sheet.name));
  for(const number of [labels.number,''])
    assert.equal(matchRevitSheet({},5,project,{...labels,number}).sheet,sheet);
});

test('Respect rotated crop coordinates and skip vertical grid text',()=>{
  const label=readRevitLabel({...viewport,transform:[0,2,2,0,-40,-20]},[
    {str:sheet.name,width:160,transform:[0,7,-7,0,40,60]},
    {str:floor.name,width:160,transform:[14,0,0,14,40,60]}
  ]);
  assert.deepEqual(label,{headings:[sheet.name],number:''});
});

test('Distinct floors, blocks, ranges and duplicate titles cannot silently cross sheets or models',()=>{
  const label={number:'',headings:[sheet.name]};
  for(const other of [sheet.name.replace('B3','B30'),sheet.name.replace('А БЛОК','Б БЛОК'),
    sheet.name.replace('B3','B3-5'),sheet.name.replace('ЗООРИЙН','ХАНЫН')])
    assert.equal(matchRevitSheet({},1,project,{headings:[other]}).sheet,undefined);
  assert.equal(matchRevitSheet({},1,[sheet,{...sheet,number:'Х-1'}],label).kind,'duplicateTitle');
  assert.equal(matchRevitSheet({},1,project,{headings:[floor.name,sheet.name]}).kind,'duplicateTitle');
  assert.equal(matchRevitSheet({},1,[sheet,{...floor,port:47821}],label).kind,'projects');
  assert.equal(matchRevitSheet({},1,project,{...label,number:floor.number}).confirm,floor);
  assert.equal(matchRevitSheet({},1,project,{...label,number:'Х-999'}).confirm,sheet);
  assert.deepEqual(readRevitLabel(viewport,[]),{headings:[],number:''});
});
