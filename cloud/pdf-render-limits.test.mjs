import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reduceScan, SoftwareCanvasFactory } from '../web/pdf-render-limits.mjs';

test('a large grayscale scan is averaged into RGB including the partial edge', () => {
  const source = new Uint8Array(8193);
  source.set([50, 200]);
  source[8192] = 40;
  const image = reduceScan(source, 8193, 1, 1);
  assert.equal(image.width, 4097);
  assert.equal(image.height, 1);
  assert.deepEqual([...image.pixels.subarray(0, 3)], [125, 125, 125]);
  assert.deepEqual([...image.pixels.subarray(-3)], [40, 40, 40]);
});

test('software scratch canvas allocations are bounded and freed', () => {
  const ownerDocument = { createElement: () => ({ getContext: (_type, options) => options }) };
  const factory = new SoftwareCanvasFactory({ ownerDocument });
  assert.throws(() => factory.create(8192, 8192), { name: 'PDFRenderLimit' });
  const first = factory.create(4096, 4096);
  const second = factory.create(4096, 4096);
  assert.equal(first.context.willReadFrequently, true);
  assert.throws(() => factory.create(1, 1), { name: 'PDFRenderLimit' });
  factory.destroy(first);
  assert.doesNotThrow(() => factory.create(1, 1));
  factory.destroy(second);
});
