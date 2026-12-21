import { hex, HttpError, now, require } from './http.mjs';

const mib = 1024 * 1024;
export const pdfLimit = 2 * 1024 * mib;
// Every PDF is sent in parts that stream straight into R2, so the Worker does
// no per-byte work and stays inside the Workers Free CPU limit. 8 MiB parts
// (R2's minimum is 5 MiB) let the browser keep several requests in flight.
export const pdfPartSize = 8 * mib;
export const attachmentLimit = 20 * mib;
const userLimit = 5 * 1024 * mib;
const totalLimit = 20 * 1024 * mib;

export function pdfSignature(bytes) {
  require(new TextDecoder().decode(bytes.subarray(0, 1024)).includes('%PDF-'), 400, 'Expected a PDF');
}

export async function openPDFBody(request, length) {
  require(Number.isSafeInteger(length) && length > 0 && request.body, 400, 'Invalid PDF length');
  const [inspection, source] = request.body.tee();
  const reader = inspection.getReader();
  const prefix = new Uint8Array(Math.min(length, 1024));
  try {
    let offset = 0;
    while (offset < prefix.length) {
      const { value, done } = await reader.read();
      require(!done, 400, 'Incomplete PDF body');
      const bytes = value.subarray(0, prefix.length - offset);
      prefix.set(bytes, offset);
      offset += bytes.length;
    }
    pdfSignature(prefix);
  } catch (error) {
    void source.cancel().catch(() => {});
    throw error;
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return source;
}

export async function streamToR2(source, length, upload, hash = false) {
  const fixed = new FixedLengthStream(length);
  const digest = hash ? new crypto.DigestStream('SHA-256') : null;
  const writer = digest?.getWriter();
  const checksum = digest?.digest.then(bytes => hex(new Uint8Array(bytes)));
  const data = writer ? source.pipeThrough(new TransformStream({
    async transform(chunk, controller) {
      await writer.write(chunk);
      controller.enqueue(chunk);
    },
    flush: () => writer.close()
  })) : source;
  const transfer = new AbortController();
  const pumping = data.pipeTo(fixed.writable, { signal: transfer.signal }).catch(async error => {
    await writer?.abort(error).catch(() => {});
    throw error;
  });
  const storing = Promise.resolve().then(() => upload(fixed.readable)).then(object => {
    require(object, 409, 'Upload already exists');
    return object;
  }).catch(error => {
    transfer.abort(error);
    throw error;
  });
  const [object, sha256] = await Promise.all([storing, checksum, pumping]);
  return { object, sha256 };
}

export function reserveAsset(db, key, author, bytes) {
  return db.prepare(`INSERT INTO assets(key,author,bytes,created)
    SELECT ?,?,?,? WHERE ? + (SELECT COALESCE(SUM(bytes),0) FROM assets WHERE author=?) <= ?
    AND ? + (SELECT COALESCE(SUM(bytes),0) FROM assets) <= ?`)
    .bind(key, author, bytes, now(), bytes, author, userLimit, bytes, totalLimit);
}

export async function publishFile(db, bucket, { key, author, data, bytes = data.length, type, statements }) {
  const reservation = await reserveAsset(db, key, author, bytes).run();
  require(reservation.meta.changes === 1, 507, 'Pilot storage limit reached');
  let wroteObject = false;
  try {
    const put = body => bucket.put(key, body, {
      onlyIf: new Headers({ 'If-None-Match': '*' }), httpMetadata: { contentType: type }
    });
    // Hash a stream only when its statements record the checksum.
    const { object: stored, sha256 } = data instanceof ReadableStream
      ? await streamToR2(data, bytes, put, typeof statements === 'function') : { object: await put(data) };
    require(stored, 409, 'Upload already exists');
    wroteObject = true;
    require(stored.size === bytes, 503, 'Uploaded file length could not be verified');
    const mutations = typeof statements === 'function' ? statements(sha256) : statements;
    await db.batch([...mutations, db.prepare('UPDATE assets SET ready=1 WHERE key=?').bind(key)]);
  } catch (error) {
    // Recheck publication before deleting. Keep the reservation if Cloudflare cannot confirm the result.
    try {
      const ready = await db.prepare('SELECT ready FROM assets WHERE key=?').bind(key).first('ready');
      if (ready === 1) return;
      if (ready === 0 && (wroteObject || !await bucket.head(key))) {
        if (wroteObject) await bucket.delete(key);
        await db.prepare('DELETE FROM assets WHERE key=? AND ready=0').bind(key).run();
      }
    } catch { console.warn('Upload reservation requires reconciliation'); }
    throw error;
  }
}

function requestedRange(value, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(value);
  const invalid = () => new HttpError(416, 'Invalid byte range', { 'Content-Range': `bytes */${size}` });
  if (!match || (!match[1] && !match[2])) throw invalid();
  if (!match[1]) {
    const length = Math.min(size, Number(match[2]));
    if (!length) throw invalid();
    return { offset: size - length, length };
  }
  const offset = Number(match[1]);
  const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (offset >= size || end < offset) throw invalid();
  return { offset, length: end - offset + 1 };
}

export async function downloadFile(bucket, asset, request, type, name, inline = false) {
  const range = request.method === 'GET' ? request.headers.get('Range') : null;
  const part = range ? requestedRange(range, asset.bytes) : null;
  const obj = request.method === 'HEAD' ? await bucket.head(asset.asset) : await bucket.get(asset.asset, part ? { range: part } : undefined);
  require(obj, 503, 'File unavailable');
  const headers = new Headers({
    'Content-Type': type,
    'ETag': obj.httpEtag,
    'Accept-Ranges': 'bytes',
    'Content-Length': String(part?.length ?? asset.bytes),
    'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16)}`)}`
  });
  if (inline) headers.set('Content-Disposition', 'inline');
  if (part) headers.set('Content-Range', `bytes ${part.offset}-${part.offset + part.length - 1}/${asset.bytes}`);
  return new Response(obj.body ?? null, { status: part ? 206 : 200, headers });
}
