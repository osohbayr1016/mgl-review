import test from 'node:test';
import assert from 'node:assert/strict';
import {LiveClient,onlinePeople,sameViewport} from '../web/live.mjs';

test('online people count accounts across tabs while keeping namesakes separate',()=>{
 const me={connection:'here',actor:'user',name:'Бат'};
 const other={connection:'there',actor:'peer',name:'Бат',revision:'rev',page:2};
 const people=onlinePeople([{...me,connection:'tab',revision:'rev'},other,me,
  {...other,connection:'older',page:1}],me.connection);
 assert.equal(people.size,2);
 assert.equal(people.get('user'),me);
 assert.equal(people.get('peer'),other);
 assert.equal(onlinePeople([],null).size,0);
});

test('prefer an available view and support older presence messages without actor IDs',()=>{
 const peer={connection:'active',actor:'p',name:'Бат',revision:'rev'};
 const waiting={connection:'loading',actor:'p',name:'Бат'};
 assert.equal(onlinePeople([waiting,peer],'mine').get('p'),peer);
 assert.equal(onlinePeople([peer,waiting],'mine').get('p'),peer);
 assert.equal(onlinePeople([{connection:'a',name:'Бат'},{connection:'b',name:'Бат'}],'a').size,2);
});

test('following reacts to the view, ignoring cursor and draft updates',()=>{
 const view={revision:'v1',page:1,rotation:0,zoom:1,cx:.4,cy:.5};
 assert.equal(sameViewport(null,view),false);
 assert.equal(sameViewport(view,{...view,x:.25,y:.1,sketch:{tick:2}}),true);
 for(const key of Object.keys(view))assert.equal(sameViewport(view,{...view,[key]:null}),false,key);
});
globalThis.location={href:'https://review.example/'};
class Socket{static OPEN=1;static instances=[];constructor(url){this.url=String(url);this.readyState=1;this.bufferedAmount=0;this.sent=[];Socket.instances.push(this);}send(m){this.sent.push(JSON.parse(m));}close(){this.readyState=3;this.onclose?.({code:1006});}message(m){this.onmessage?.({data:JSON.stringify(m)});}}
globalThis.WebSocket=Socket;
const tick=()=>new Promise(r=>setTimeout(r,0));
test('cursor commits only after successful reconciliation; reconnect replays',async()=>{let fail=false;const states=[],seen=[];const live=new LiveClient({onChange:async m=>{if(fail)throw Error('network');seen.push(m.seq);},onPresence:()=>{},onState:s=>states.push(s)});live.open('abc');let ws=Socket.instances.at(-1);ws.onopen();ws.message({type:'snapshot',seq:1});await tick();assert.equal(live.seq,1);live.publish({x:.1});assert.equal(ws.sent[0].type,'presence');fail=true;ws.message({type:'changes',seq:2});await tick();assert.equal(live.seq,1);assert.equal(states.at(-1),'Reconnecting');clearTimeout(live.timer);fail=false;live.connect();ws=Socket.instances.at(-1);assert.match(ws.url,/after=1$/);ws.message({type:'changes',seq:2});await tick();assert.equal(live.seq,2);assert.deepEqual(seen,[1,2]);live.close();});
test('switching document invalidates previous socket',async()=>{let received=[];const live=new LiveClient({onChange:async(m,d)=>received.push(d),onPresence:()=>{},onState:()=>{}});live.open('one');const stale=Socket.instances.at(-1);live.open('two');stale.message({type:'snapshot',seq:99});Socket.instances.at(-1).message({type:'snapshot',seq:3});await tick();assert.deepEqual(received,['two']);assert.equal(live.seq,3);live.close();});
test('identical presence is suppressed and reconnect sends fresh presence',()=>{const live=new LiveClient({onChange:async()=>{},onPresence:()=>{},onState:()=>{}});live.open('abc');let ws=Socket.instances.at(-1);live.publish({x:.1});live.publish({x:.1});live.publish({x:.2});assert.equal(ws.sent.length,2);ws.close();clearTimeout(live.timer);live.connect();ws=Socket.instances.at(-1);live.publish({x:.2});assert.equal(ws.sent.length,1);live.close();});
test('workspace snapshot resumes from its consistent cursor without redundant reload',()=>{const live=new LiveClient({onChange:async()=>{},onPresence:()=>{},onState:()=>{}});live.open('doc',42);assert.match(Socket.instances.at(-1).url,/after=42$/);assert.equal(live.seq,42);live.close();});
