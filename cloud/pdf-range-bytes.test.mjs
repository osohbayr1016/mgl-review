import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PDFRangeBytes } from './pdf-range-bytes.mjs';

test('PDF ranges address the tail of a 2 GiB file without a contiguous file buffer', () => {
  const length = 2 ** 31 - 1;
  const tail = length - 7;
  const ranges = new PDFRangeBytes(length, 4);
  const first = Uint8Array.of(1, 2, 3, 4);
  ranges.set(first, tail);
  ranges.set(Uint8Array.of(5, 6, 7), tail + 4);
  assert.equal(ranges.at(length - 1), 7);
  assert.equal(ranges.subarray(tail, tail + 3).buffer, first.buffer);
  assert.deepEqual(ranges.subarray(tail + 2, length), Uint8Array.of(3, 4, 5, 6, 7));
  assert.throws(() => ranges.set(first, tail + 1), /Unaligned/);
});
