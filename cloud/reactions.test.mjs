import assert from 'node:assert/strict';
import {test} from 'node:test';
import worker from './worker.mjs';
import {fixture,doc,revision,issue} from './layer-fixture.mjs';
import {checkedSketch,sketchOf,sketchShape} from '../web/sketch.mjs';
import library from '../web/emoji.json' with {type:'json'};
import {glyphs} from '../web/emoji-glyphs.mjs';

test('Stamp previews carry a library index and keep message text private',()=>{
  assert.deepEqual(glyphs,library.map(row=>row[0]));
  const shape={kind:'pin',label:'👩🏽‍💻',points:[{x:.31,y:.46}]};
  const sent=sketchOf({shape,instruction:'private message'});
  assert(!JSON.stringify(sent).includes('private'));
  assert.deepEqual(sketchShape(checkedSketch(sent)),shape);
  assert.equal(checkedSketch({...sent,icon:glyphs.length}).icon,undefined);
  assert.equal(sketchOf({shape:{...shape,label:'private message'}}).icon,undefined);
});

test('Full picker, revision and markup reactions, independent versions and replay',async()=>{
  const {request,sqlite}=await fixture(worker);
  const path='revisions/'+revision+'/reactions';
  const set=(actor,target,emoji,version=0)=>request(path,actor,'PUT',{target,emoji,version,actor:'other'});
  assert.equal(new Set(library.map(row=>row[0])).size,3972);
  const seq=sqlite.prepare('SELECT MAX(seq) AS seq FROM journal').get().seq;
  assert.equal((await request(path,'other')).status,404);
  assert.equal((await set('other','','❤️')).status,404);
  assert.equal((await set('owner','','❤️❤️')).status,400);
  assert.equal((await set('owner','d'.repeat(32),'😠')).status,409);
  assert.equal((await set('owner','','❤️')).status,200);
  assert.equal((await set('peer','','😠')).status,200);
  assert.equal((await set('owner',issue,'👩🏽‍💻')).status,200);
  assert.equal((await set('owner','','😠')).status,409);
  assert.equal((await set('owner','','🔥',1)).status,200);
  assert.equal((await set('owner','','',2)).status,200);
  const rows=await (await request(path,'peer')).json();
  assert.deepEqual(rows.map(r=>[r.actor,r.emoji,r.version]),[['owner','',3],['peer','😠',1],['owner','👩🏽‍💻',1]]);
  assert.equal(sqlite.prepare('SELECT version FROM issues').get().version,0);
  const changes='documents/'+doc+'/changes?after='+seq;
  const replay=await (await request(changes+'&reactions=1','peer')).json();
  assert.equal(replay.events.length,5);
  assert(replay.events.every(e=>e.kind==='reaction'&&e.ref===revision));
  assert.deepEqual((await (await request(changes)).json()).events,[]);
  await request('issues/'+issue+'/markup','owner','DELETE',{version:0});
  assert.equal((await set('peer',issue,'😂')).status,409);
  assert.equal((await (await request(path)).json()).length,2);
  sqlite.close();
});

test('A member can react to a standalone markup and its deletion hides the reaction',async()=>{
  const {request,sqlite}=await fixture(worker);
  const response=await request('documents/'+doc+'/markups','peer','POST',{
    revision,page:1,shape:{kind:'pin',points:[{x:.3,y:.4}]}
  });
  assert.equal(response.status,200);
  const {id}=await response.json();
  const path='revisions/'+revision+'/reactions';
  assert.equal((await request(path,'owner','PUT',{target:id,emoji:'❤️',version:0})).status,200);
  assert.equal((await (await request(path,'peer')).json())[0].target,id);
  assert.equal((await request('markups/'+id,'peer','DELETE',{version:0})).status,200);
  assert.deepEqual(await (await request(path,'owner')).json(),[]);
  sqlite.close();
});

test('Sketch sampling preserves endpoints, strips free text and stays inside the socket limit',()=>{
  const points=Array.from({length:2048},(_,i)=>({x:1,y:i===0?0:1}));
  const sketch=sketchOf({layer_id:revision,shape:{kind:'pen',points,label:'Private'}});
  assert.deepEqual(checkedSketch({...sketch,url:'Private'}),sketch);
  assert.equal(checkedSketch({...sketch,xy:[0,10001]}),undefined);
  assert.equal(checkedSketch({...sketch,kind:'image'}),undefined);
  assert.equal(checkedSketch({...sketch,xy:Array(98).fill(0)}),undefined);
  assert.equal(sketch.xy.length,96);
  assert.deepEqual(sketchShape(sketch).points.at(-1),points.at(-1));
  assert.deepEqual(sketchShape(sketch).points[0],points[0]);
  const u=0.12345678901234567;
  const data=JSON.stringify({type:'presence',revision,page:200,x:u,y:u,cx:u,cy:u,zoom:u,rotation:270,sketch});
  assert(data.length<=1024&&!data.includes('Private'));
});
