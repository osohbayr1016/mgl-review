import assert from 'node:assert/strict';
import test from 'node:test';
import {compareAssigneeNames, indexPeople, suggestPeople} from '../web/assignee-search.mjs';

const people = indexPeople([
  {id:'one', name:'Бат Өсөхбаяр', label:'Өсөхбаяр Б.'},
  {id:'two', name:'Энх Сүхбаатар', label:'Сүхбаатар Э.'},
  {id:'three', name:'Цэнд Бат-Эрдэнэ', label:'Бат-Эрдэнэ Ц.'},
  {id:'four', name:'Dorj Shinebayar', label:'Shinebayar D.'},
  {id:'five', name:'Ганхүү Бат', label:'Бат Г.'}
]);
const ids = query => suggestPeople(people, query).map(person => person.id);

test('finds Management members by team name without using their role or changing name matches', () => {
  const roster = indexPeople([
    {id:'a', name:'Бат Мандах', label:'Мандах Б.', role:'reviewer'},
    {id:'b', name:'Цэнд Номин', label:'Номин Ц.', role:'employee', management:true}
  ]);
  for (const query of ['Management', 'MGMT', 'Менежментийн баг']) {
    assert.deepEqual(suggestPeople(roster, query).map(person => person.id), ['b']);
  }
  assert.deepEqual(suggestPeople(roster, 'man').map(person => person.id), ['a']);
});

test('orders all Mongolian letters, including Е/Ё, О/Ө and У/Ү', () => {
  const alphabet = [...'АБВГДЕЁЖЗИЙКЛМНОӨПРСТУҮФХЦЧШЩЪЫЬЭЮЯ'];
  const choices = alphabet.map(givenName => ({givenName, name:givenName})).reverse();
  assert.deepEqual(choices.sort(compareAssigneeNames).map(person => person.givenName), alphabet);
  const names = ['Есүгэн','Ёндон','Оюун','Өлзий','Уянга','Үйлст'];
  const reversed = names.map(givenName => ({givenName,name:givenName})).reverse();
  assert.deepEqual(reversed.sort(compareAssigneeNames).map(person => person.givenName), names);
});

test('sorts by the complete given name before using the surname to break ties', () => {
  const choices = [
    {givenName:'Бат Баяр', name:'Амар Бат Баяр'},
    {givenName:'Бат', name:'Цэнд Бат'},
    {givenName:'Бат', name:'Энх Бат'}
  ];
  assert.deepEqual(choices.reverse().sort(compareAssigneeNames).map(person => person.name),
    ['Цэнд Бат', 'Энх Бат', 'Амар Бат Баяр']);
});

test('finds Mongolian names by either script and common transliterations', () => {
  for (const query of ['ӨСӨХ', 'osokhbayar', 'Osohbayar', 'Usukhbayar', 'Ösökhbayar', 'өсөх bayar']) {
    assert.equal(ids(query)[0], 'one', query);
  }
  for (const query of ['СҮХ', 'Sukhbaatar', 'SUEHBAATAR']) assert.equal(ids(query)[0], 'two', query);
  assert.equal(ids('Шинэбаяр')[0], 'four');
  assert.equal(ids('DORJ ШИНЭ')[0], 'four');
});

test('finds full names, swapped names, initials and names typed without punctuation', () => {
  for (const query of ['Цэнд Бат-Эрдэнэ', 'bat erdene tsend', 'Ц. Бат-Эрд', 'bat-erdene ts.', 'baterdene']) {
    assert.equal(ids(query)[0], 'three', query);
  }
  assert.equal(ids('  Бат  ')[0], 'one');
  for (const query of ['', '  ', '.-', 'No match']) assert.deepEqual(ids(query), [], query);
});

test('keeps original identities for the same name and respects the result limit', () => {
  const duplicates = indexPeople([
    {id:'a', name:'Ган Бат', label:'Бат Г.'}, {id:'b', name:'Ган Бат', label:'Бат Г.'}
  ]);
  assert.deepEqual(suggestPeople(duplicates, 'gan bat').map(person => person.id), ['a', 'b']);
  assert.deepEqual(suggestPeople(duplicates, 'gan bat', 1).map(person => person.id), ['a']);
});
