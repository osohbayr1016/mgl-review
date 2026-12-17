import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cropBox,coversCrop} from '../web/reply-screenshot.mjs';

const page={left:-212,top:88,right:650,bottom:911};
const view={left:80,top:72,right:990,bottom:765};
test('screenshot drag in either direction stays within the visible part of one sheet',()=>{
  const a={x:95,y:104}, b={x:721,y:790};
  const box={left:95,top:104,right:650,bottom:765,width:555,height:661};
  assert.deepEqual(cropBox(a,b,page,view),box);
  assert.deepEqual(cropBox(b,a,page,view),box);
  assert.deepEqual(cropBox(a,{x:-30,y:60},page,view),{left:80,top:88,right:95,bottom:104,width:15,height:16});
  assert.equal(cropBox(a,{x:97,y:210},page,view),null);
  assert.equal(cropBox(b,{x:770,y:810},page,view),null);
});
test('a preview can fill missing detail but an unloaded section cannot be sent as blank paper',()=>{
  const box={left:1,right:100,top:20,bottom:80};
  const left={left:0,right:50,top:0,bottom:100};
  const top={left:50,right:110,top:0,bottom:50};
  const bottom={left:50,right:110,top:50,bottom:100};
  assert.ok(coversCrop(box,[left,top,bottom]));
  assert.ok(coversCrop(box,[left,top,box]));
  assert.ok(!coversCrop(box,[]));
  assert.ok(!coversCrop(box,[top,bottom]));
  assert.ok(!coversCrop(box,[left,top,{...bottom,top:51}]));
  assert.ok(!coversCrop(box,[left,top,{...bottom,left:51}]));
});
