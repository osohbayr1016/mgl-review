import { openPDFBody, pdfLimit, pdfPartSize, reserveAsset, singlePdfLimit, streamToR2 } from './files.mjs';
import { idPattern, newId, now, require, unixNow } from './http.mjs';
import { permitUpload, requirePages, uploadInput, uploadStatements } from './review.mjs';
import { publishedBatchUpload } from './upload-keys.mjs';

const lifetime = 24 * 60 * 60;
const result = row => ({ document: row.document_id, revision: row.revision_id, pages: row.pages });

function lookup(db, id, author) {
  return db.prepare(`SELECT u.*,a.bytes,a.ready FROM pdf_uploads u JOIN assets a ON a.key=u.asset
    WHERE u.id=? AND a.author=?`).bind(id, author).first();
}

async function active(db, id, actor) {
  const row = await lookup(db, id, actor.id);
  require(row, 404, 'Upload not found');
  if (row.ready) require(!await db.prepare('SELECT 1 FROM deleted_documents WHERE doc=?').bind(row.document_id).first(),
    410, 'This PDF was deleted. Start a new upload.');
  require(row.ready || row.expires > unixNow(), 410, 'Upload expired; select the PDF again');
  await permitUpload(db, actor, JSON.parse(row.input).drawing);
  return row;
}

function partList(db, id) {
  return db.prepare('SELECT number,etag FROM pdf_upload_parts WHERE upload=? ORDER BY number').bind(id).all();
}

async function status(db, row) {
  if (row.ready) return { id: row.id, completed: result(row) };
  const { results } = await partList(db, row.id);
  return { id: row.id, partSize: row.part_bytes, uploadedParts: results.map(part => part.number) };
}

async function releaseExpired(db, bucket) {
  // Give an upload that started before expiry time to finish its last R2 request.
  const { results } = await db.prepare(`SELECT u.id,u.asset,u.r2_id FROM pdf_uploads u JOIN assets a ON a.key=u.asset
    WHERE a.ready=0 AND u.expires<=? ORDER BY u.expires LIMIT 4`).bind(unixNow() - 3600).all();
  for (const row of results) {
    try {
      // Preserve any complete object while its metadata is reconciled.
      if (await bucket.head(row.asset)) continue;
      try { await bucket.resumeMultipartUpload(row.asset, row.r2_id).abort(); }
      catch (error) { if (!/10024|upload (does not exist|not found)/i.test(String(error))) throw error; }
      if (await bucket.head(row.asset)) continue;
      await db.batch([
        db.prepare('DELETE FROM pdf_upload_parts WHERE upload=?').bind(row.id),
        db.prepare('DELETE FROM pdf_uploads WHERE id=?').bind(row.id),
        db.prepare('DELETE FROM assets WHERE key=? AND ready=0').bind(row.asset)
      ]);
    } catch { console.warn('Expired PDF upload could not be reclaimed'); }
  }
}

export async function startPDFUpload(db, bucket, actor, query, body) {
  const { id, bytes, pages, fileKey } = body;
  require(typeof id === 'string' && idPattern.test(id) && typeof fileKey === 'string' && /^[a-f0-9]{64}$/.test(fileKey), 400, 'Invalid upload identifier');
  require(Number.isSafeInteger(bytes) && bytes > singlePdfLimit, 400, 'Use single upload for this PDF');
  require(bytes <= pdfLimit, 413, 'PDF exceeds the 2 GiB limit');
  requirePages(pages);
  const drawing = uploadInput(query);
  const input = JSON.stringify({ drawing, fileKey });
  const reuse = async row => {
    require(row.input === input && row.pages === pages && row.bytes === bytes, 409, 'Upload selection changed');
    return status(db, await active(db, id, actor));
  };
  if (drawing.entry) {
    await permitUpload(db, actor, drawing);
    const completed = await publishedBatchUpload(db, actor, drawing, pages, bytes);
    if (completed) return { id, completed };
  }
  const existing = await lookup(db, id, actor.id);
  if (existing) return reuse(existing);
  const doc = drawing.existing ?? newId();
  await uploadStatements(db, actor, drawing, doc);
  await releaseExpired(db, bucket);
  const revision = newId();
  const key = `revisions/${revision}/original.pdf`;
  const handle = await bucket.createMultipartUpload(key, {
    httpMetadata: { contentType: 'application/pdf' }, customMetadata: { upload: id }
  });
  try {
    const [reservation] = await db.batch([
      reserveAsset(db, key, actor.id, bytes),
      db.prepare(`INSERT INTO pdf_uploads(id,asset,r2_id,document_id,revision_id,input,pages,part_bytes,expires)
        SELECT ?,key,?,?,?,?,?,?,? FROM assets WHERE key=?`)
        .bind(id, handle.uploadId, doc, revision, input, pages, pdfPartSize, unixNow() + lifetime, key)
    ]);
    require(reservation.meta.changes === 1, 507, 'Review storage limit reached');
    return { id, partSize: pdfPartSize, uploadedParts: [] };
  } catch (error) {
    const previous = await lookup(db, id, actor.id);
    if (previous?.r2_id !== handle.uploadId) await handle.abort().catch(() => {});
    if (previous) return reuse(previous);
    throw error;
  }
}

export async function uploadPDFPart(db, bucket, request, actor, id, value) {
  const row = await active(db, id, actor);
  require(!row.ready, 409, 'PDF is already published');
  const number = Number(value);
  const offset = (number - 1) * row.part_bytes;
  require(/^\d+$/.test(value) && Number.isSafeInteger(number) && number > 0 && offset < row.bytes, 400, 'Invalid upload part');
  const expected = Math.min(row.part_bytes, row.bytes - offset);
  require(request.headers.get('Content-Length') === String(expected) && request.body, 400, 'Incorrect upload part size');
  const saved = await db.prepare('SELECT etag FROM pdf_upload_parts WHERE upload=? AND number=?').bind(id, number).first();
  if (saved) return { number };
  const handle = bucket.resumeMultipartUpload(row.asset, row.r2_id);
  const part = number === 1
    ? (await streamToR2(await openPDFBody(request, expected), expected, body => handle.uploadPart(number, body))).object
    : await handle.uploadPart(number, request.body);
  await db.prepare(`INSERT INTO pdf_upload_parts(upload,number,etag)
    SELECT u.id,?,? FROM pdf_uploads u JOIN assets a ON a.key=u.asset WHERE u.id=? AND a.ready=0
    ON CONFLICT(upload,number) DO UPDATE SET etag=excluded.etag`).bind(part.partNumber, part.etag, id).run();
  return { number };
}

export async function completePDFUpload(db, bucket, actor, id) {
  const row = await active(db, id, actor);
  if (row.ready) return result(row);
  const drawing = JSON.parse(row.input).drawing;
  const statements = await uploadStatements(db, actor, drawing, row.document_id);
  let object = await bucket.head(row.asset);
  if (!object) {
    const { results } = await partList(db, id);
    require(results.length === Math.ceil(row.bytes / row.part_bytes) && results.every((part, index) => part.number === index + 1),
      409, 'Wait for all PDF parts to finish uploading');
    try {
      object = await bucket.resumeMultipartUpload(row.asset, row.r2_id)
        .complete(results.map(({ number, etag }) => ({ partNumber: number, etag })));
    } catch (error) {
      object = await bucket.head(row.asset);
      if (!object) throw error;
    }
  }
  require(object.size === row.bytes && object.customMetadata?.upload === id && object.etag, 503, 'Uploaded PDF could not be verified');
  try {
    await db.batch([
      ...statements,
      db.prepare(`INSERT OR IGNORE INTO revisions(id,doc,author,asset,sha256,pages,created) VALUES(?,?,?,?,?,?,?)`)
        .bind(row.revision_id, row.document_id, actor.id, row.asset, '', row.pages, now()),
      db.prepare('UPDATE pdf_uploads SET content_etag=? WHERE id=?').bind(object.etag, id),
      db.prepare('UPDATE assets SET ready=1 WHERE key=?').bind(row.asset),
      db.prepare('DELETE FROM pdf_upload_parts WHERE upload=?').bind(id)
    ]);
  } catch (error) {
    const completed = await publishedBatchUpload(db, actor, drawing, row.pages, row.bytes);
    if (completed) return completed;
    throw error;
  }
  return result(row);
}
