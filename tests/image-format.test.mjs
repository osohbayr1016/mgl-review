import assert from 'node:assert/strict';
import { test } from 'node:test';
import { imageFormat } from '../web/image-format.mjs';

const text = value => new TextEncoder().encode(value);
function chunk(type, data) {
  const bytes = new Uint8Array(8 + data.length + (data.length & 1));
  bytes.set(text(type));
  new DataView(bytes.buffer).setUint32(4, data.length, true);
  bytes.set(data, 8);
  return bytes;
}
function riff(...chunks) {
  const body = chunks.reduce((sum, item) => sum + item.length, 4);
  const bytes = new Uint8Array(8 + body);
  bytes.set(text('RIFF'));
  new DataView(bytes.buffer).setUint32(4, body, true);
  bytes.set(text('WEBP'), 8);
  let offset = 12;
  for (const item of chunks) { bytes.set(item, offset); offset += item.length; }
  return bytes;
}
const vp8l = (width, height) => {
  const data = new Uint8Array(9);
  data[0] = 0x2f;
  new DataView(data.buffer).setUint32(1, (width - 1) | ((height - 1) << 14), true);
  return chunk('VP8L', data);
};
const vp8x = (width, height) => {
  const data = new Uint8Array(10);
  data[0] = 0x20;
  for (const [at, value] of [[4, width - 1], [7, height - 1]]) {
    data[at] = value & 255; data[at + 1] = value >> 8 & 255; data[at + 2] = value >> 16;
  }
  return chunk('VP8X', data);
};

test('Chromium lossless WebP with an extended header and colour profile', () => {
  // Edge writes VP8X, an odd-sized ICCP profile, then the lossless image.
  const image = riff(vp8x(2048, 1447), chunk('ICCP', new Uint8Array(457)), vp8l(2048, 1447));
  assert.deepEqual(imageFormat(image), { format: 'webp', size: [2048, 1447] });
  assert.deepEqual(imageFormat(riff(vp8l(192, 136))), { format: 'webp', size: [192, 136] });
});

test('lossy, animated, inconsistent or truncated WebP is rejected', () => {
  assert.equal(imageFormat(riff(chunk('VP8 ', new Uint8Array(10)))), null);
  assert.equal(imageFormat(riff(vp8x(10, 10), chunk('ANIM', new Uint8Array(6)), vp8l(10, 10))), null);
  assert.equal(imageFormat(riff(vp8x(10, 11), vp8l(10, 10))), null);
  assert.equal(imageFormat(riff(vp8l(10, 10), vp8l(10, 10))), null);
  assert.equal(imageFormat(riff(vp8l(10, 10)).subarray(0, 25)), null);
});

test('PNG headers report their size', () => {
  const image = new Uint8Array(33);
  const view = new DataView(image.buffer);
  [0x89504e47, 0x0d0a1a0a, 13, 0x49484452, 1600, 800].forEach((n, i) => view.setUint32(i * 4, n));
  assert.deepEqual(imageFormat(image), { format: 'png', size: [1600, 800] });
  image[1] = 0;
  assert.equal(imageFormat(image), null);
});
