import {test} from 'node:test';
import assert from 'node:assert/strict';
import {matchRevitSheet} from '../web/revit-pick.mjs';
import {readRevitLabel,titleKey} from '../web/revit-title.mjs';

const viewport={width:1200,height:840,transform:[1,0,0,-1,-20,860]};
const run=(str,x,y,h=14,width=str.length*6)=>({str,width,transform:[h,0,0,h,x+20,860-y]});
const sheet={model:'a'.repeat(64),port:47827,number:'АР+Х301',name:'B3 ЗООРИЙН ДАВХРЫН БАЙГУУЛАЛТ /А БЛОК/'};
const floor={...sheet,number:'АР+Х302',name:'B4 ЗООРИЙН ДАВХРЫН БАЙГУУЛАЛТ /А БЛОК/'};
const project=[floor,sheet];

test('read only the performer row across an empty signature column in a cropped stamp',()=>{
  const stamp=[
    run('Архитектор',768,753,12),run('Н.Амар',930,753,12),
    run('гүйцэт',768,775,12),run('гэсэн',804,775,12),
    run('Шалгасан',768,797,12),run('Д.Саран',930,797,12),
    run('ТГ шифр:',1020,781,8),run('MEC-23/09',1020,796,12),
    run('Гүйцэтгэсэн: Б.Бусад',405,320,12)
  ];
  assert.equal(readRevitLabel(viewport,stamp).performer,undefined);
  const names=[run('Өсөхбаяр',942,775,12),run('Б.',930,775,12)];
  assert.equal(readRevitLabel(viewport,[...names,...stamp]).performer,'Б.Өсөхбаяр');
  assert.equal(readRevitLabel(viewport,[...names,...stamp,run('Гүйцэтгэсэн: Д.Саран',440,797)]).performer,undefined);
});

test('performer respects printed rotation, missing text and unrelated rows',()=>{
  const rotated={...viewport,transform:[0,2,2,0,-40,-20]};
  const text='ГҮЙЦЭТГЭСЭН: Б. Өсөхбаяр';
  assert.equal(readRevitLabel(rotated,[{str:text,width:80,transform:[0,6,-6,0,405,316]}]).performer,'Б. Өсөхбаяр');
  assert.equal(readRevitLabel(viewport,[run('Шалгасан: Б.Өсөхбаяр',820,780)]).performer,undefined);
  assert.equal(readRevitLabel(viewport,[run('Гүйцэтгэсэн',810,782,10),run('Б.Өсөхбаяр',1060,782,10)]).performer,undefined);
  assert.equal(readRevitLabel(viewport,[run('Гүйцэтгэсэн: Б.Өсөхбаяр, Г.Бат',680,782,10)]).performer,undefined);
  const dense=[run(text,680,782),...Array(2000).fill(run('1',120,800))];
  assert.equal(readRevitLabel(viewport,dense).performer,undefined);
});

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
