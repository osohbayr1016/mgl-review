import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cell, identify, sheetName } from '../web/sheet-names.mjs';

test('uncertain values return no sheet name', () => {
  const cells = [cell('1:100', .82, .06, .02), cell('2026-12-14', .78, .03, .01)];
  assert.equal(identify(cells), null);
  cells.push(cell('A-101', .88, .05, .02));
  assert.deepEqual(identify(cells), { number: 'A-101', title: '' });
  cells.push(cell('A-102', .74, .05, .02));
  assert.equal(identify(cells), null);
});

test('explicit fields beat nearby references', () => {
  const cells = [cell('A-999', .91, .02, .035),
    cell('Зургийн дугаар: ББ-012', .72, .10, .015),
    cell('Зургийн нэр: Суурийн байгуулалт', .71, .16, .015),
    cell('Scale 1:100', .76, .13, .02)];
  assert.deepEqual(identify(cells), { number: 'ББ-012', title: 'Суурийн байгуулалт' });
  assert.equal(identify([cell('102', .84, .06, .01)]), null);
  assert.deepEqual(identify([cell('Sheet Number: 102', .84, .06, .01)]), { number: '102', title: '' });
});

test('Mongolian labels are not treated as other title-block fields', () => {
  const cells = [cell('Огноо 2026', .75, .12, .015), cell('1-р давхрын байгуулалт', .74, .09, .015),
    cell('Зургийн дугаар', .73, .06, .012), cell('БА-103', .73, .03, .02)];
  assert.deepEqual(identify(cells), { number: 'БА-103', title: '1-р давхрын байгуулалт' });
});

// PDF.js text runs on a 1000 x 700 point sheet, viewport at scale 1.
const viewport = { width: 1000, height: 700, transform: [1, 0, 0, -1, 0, 700] };
const run = (str, x, y, size = 10) => ({ str, width: str.length * size * .5, transform: [size, 0, 0, size, x, y] });

test('PDF.js runs are grouped into title-block cells', () => {
  const items = [run('S-123', 430, 310), run('Sheet Title', 800, 100), run('First Floor Plan', 800, 78),
    run('Sheet No.', 800, 52), run('A-', 800, 22, 18), run('101', 818, 22, 18)];
  assert.deepEqual(sheetName(viewport, items), { number: 'A-101', title: 'First Floor Plan' });
  assert.equal(sheetName(viewport, [run('M-123', 410, 310)]), null);
});
