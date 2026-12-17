import { test } from 'node:test';
import assert from 'node:assert/strict';
import {queryAt, adjustedRefs, resolveMentions} from '../web/mentions.mjs';

const people = [{id:'1',name:'Бат'}, {id:'2',name:'Бат Эрдэнэ'}];
test('mentions use Unicode names and UTF-16 textarea positions', () => {
  assert.deepEqual(queryAt('🚪 @Ба',6),{start:3,end:6,query:'ба'});
  assert.equal(queryAt('test@Бат',8),null);
  assert.deepEqual(resolveMentions('  🚪 @бат, @Бат Эрдэнэ!',[],people),
    [{id:'1',start:3},{id:'2',start:9}]);
  assert.deepEqual(resolveMentions('@Батзориг @Бат-Эрдэнэ test@Бат @@Бат',[],people),[]);
});
test('an explicit selection distinguishes duplicate names and moves with edits', () => {
  const duplicates = [...people,{id:'3',name:'Бат'}];
  assert.throws(()=>resolveMentions('@Бат',[],duplicates),/Ижил/);
  const refs = adjustedRefs('@Бат ', 'Hi @Бат ', [{id:'3',start:0,end:4}]);
  assert.deepEqual(resolveMentions('Hi @Бат ',refs,duplicates),[{id:'3',start:3}]);
  assert.deepEqual(adjustedRefs('Hi @Бат ','Hi @Батбаяр ',refs),[]);
  assert.deepEqual(adjustedRefs('Hi @Бат ','Hi ',refs),[]);
});
