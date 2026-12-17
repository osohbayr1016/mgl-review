import assert from 'node:assert/strict';
import { test } from 'node:test';
import { downloadFile, openPDFBody } from './files.mjs';
import { readBytes } from './http.mjs';
import { markup, readMarkupImage } from './review.mjs';

test('markup image header bounds decoded dimensions independently of upload size', () => {
  function jpeg(width) {
    const header = Buffer.from([255,216,255,192,0,11,8,0,24,0,0,1,1,17,0,255,217]);
    header.writeUInt16BE(width, 9);
    return header.toString('base64');
  }
  assert.equal(readMarkupImage(jpeg(768)).length, 17);
  assert.throws(() => readMarkupImage(jpeg(769)), /too large/);
  assert.throws(() => readMarkupImage(Buffer.from([255,216,255,217]).toString('base64')), /Invalid JPEG/);
});

test('limits apply to declared and actual upload sizes', async () => {
  const request = (length, body) => new Request('https://test.invalid/', {
    method: 'POST', body, headers: length === null ? undefined : { 'Content-Length': length }
  });
  await assert.rejects(readBytes(request('5', 'test'), 4, true), { status: 413 });
  await assert.rejects(readBytes(request('5', 'test'), 6, true), { status: 400 });
  await assert.rejects(readBytes(request(null, 'test'), 4, true), { status: 411 });
  await assert.rejects(readBytes(request(null, 'test'), 3), { status: 413 });
  assert.deepEqual(await readBytes(request('4', 'test'), 4, true), new TextEncoder().encode('test'));
});

test('PDF signature inspection preserves a fragmented request stream', async () => {
  const valid = new TextEncoder().encode('%PDF-1.7\nstream\n' + 'x'.repeat(2048));
  function request(bytes) {
    return new Request('https://test.invalid/', {
      method: 'POST', duplex: 'half',
      body: new ReadableStream({ start(controller) {
        controller.enqueue(bytes.subarray(0, 3));
        controller.enqueue(bytes.subarray(3));
        controller.close();
      } })
    });
  }
  const body = await openPDFBody(request(valid), valid.length);
  assert.deepEqual(new Uint8Array(await new Response(body).arrayBuffer()), valid);
  await assert.rejects(openPDFBody(request(valid.subarray(0, 4)), valid.length), { status: 400 });
  valid[0] = 0;
  await assert.rejects(openPDFBody(request(valid), valid.length), { status: 400 });
});

test('range responses provide exact offsets and reject invalid ranges', async () => {
  const bytes = new TextEncoder().encode('abcdef');
  const asset = { asset: 'test', bytes: bytes.length };
  const bucket = {
    head: async () => ({ httpEtag: '"test"' }),
    get: async (_key, options) => ({ httpEtag: '"test"', body: options ? bytes.slice(options.range.offset, options.range.offset + options.range.length) : bytes })
  };
  const request = (range, method = 'GET') => new Request('https://test.invalid/', { method, headers: { Range: range } });
  const suffix = await downloadFile(bucket, asset, request('bytes=-2'), 'text/plain', 'test.txt');
  assert.equal(suffix.status, 206);
  assert.equal(suffix.headers.get('content-range'), 'bytes 4-5/6');
  assert.equal(await suffix.text(), 'ef');
  const head = await downloadFile(bucket, asset, request('bytes=0-3', 'HEAD'), 'text/plain', 'test.txt');
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-length'), '6');
  for (const range of ['bytes=6-', 'bytes=4-1', 'bytes=0-1,4-5', 'bytes=-0']) {
    await assert.rejects(downloadFile(bucket, asset, request(range), 'text/plain', 'test.txt'), { status: 416 });
  }
});

test('markup uses normalized numeric points and real calendar dates', () => {
  const body = { instruction: ' Review ', shape: { kind: 'pin', points: [{ x: 0, y: 1 }] }, due: '2028-02-29' };
  assert.deepEqual(markup(body), { ...body, instruction: 'Review', priority: 'normal' });
  assert.throws(() => markup({ ...body, due: '2026-02-29' }), { status: 400 });
  for (const x of ['.5', NaN, Infinity, -0.1, 1.1]) {
    assert.throws(() => markup({ ...body, shape: { kind: 'pin', points: [{ x, y: 0.5 }] } }), { status: 400 });
  }
});
