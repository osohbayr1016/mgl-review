import { readBytes, require } from './http.mjs';
import { imageFormat } from '../web/image-format.mjs';

// Sheet previews are rendered in a member's browser (usually the uploader's)
// and stored once in R2. Every other viewer downloads the same small PNGs, so
// no paid server-side renderer is needed.
const mib = 1024 ** 2;
export const revisionLimit = 256 * mib;
const fitLimit = 6 * mib;
const thumbnailLimit = 256 * 1024;

export const preparedPagesColumn = `(SELECT json_group_array(json_array(p.page,p.width,p.height,p.scale,p.sheet_number,p.sheet_title))
  FROM review_prepared_pages p WHERE p.revision=r.id) AS prepared_pages`;
export const preparationStateColumn = `(SELECT state FROM review_preview_jobs q WHERE q.revision=r.id) AS preparation_state`;
export const preparationBytesColumn = `(SELECT stored_bytes FROM review_preview_jobs q WHERE q.revision=r.id) AS preparation_bytes`;

// Lossless WebP is 3–8× smaller than PNG for drawings. Earlier sheets, and
// browsers that cannot encode lossless WebP, use PNG at the same URL.
const formats = { webp: 'image/webp', png: 'image/png' };
const imageKey = (revision, page, kind, format) => `revisions/${revision}/prepared-v1/${page}/${kind}.${format}`;

function sheetNumber(text, pages) {
  const page = Number(text);
  require(/^[1-9]\d*$/.test(text) && Number.isInteger(page) && page <= pages, 404, 'Sheet not found');
  return page;
}

export async function preparedPage(bucket, row, pageText, filename, method) {
  const page = sheetNumber(pageText, row.pages);
  require(filename === 'fit.png' || filename === 'thumb.png', 404, 'Preview not found');
  const kind = filename.slice(0, -4);
  let object, format;
  for (format of Object.keys(formats)) {
    const key = imageKey(row.id, page, kind, format);
    object = method === 'HEAD' ? await bucket.head(key) : await bucket.get(key);
    if (object) break;
  }
  require(object, 404, 'Preview not ready');
  // Prepared images of an immutable revision never change. Let the member's
  // browser keep them; authorization still runs on every cache miss.
  return new Response(object.body ?? null, { headers: {
    'Content-Type': formats[format], 'Content-Length': String(object.size), 'X-Review-Private-Immutable': '1'
  } });
}

// Only lossless WebP or PNG is accepted, so an overview never loses detail.
function imageSize(image) {
  const header = imageFormat(image);
  if (!header) throw Error('Invalid preview');
  return header;
}

// NULL is pending, an empty number records a sheet with no reliable match.
function sheetFields(name) {
  if (name === undefined) return [null, null];
  if (!name || typeof name.number !== 'string' || !/^[A-ZА-ЯЁӨҮ0-9.-]{1,24}$/u.test(name.number) ||
      typeof name.title !== 'string' || name.title.length > 360 || /[\p{Cc}\p{Cf}]/u.test(name.title)) return ['', ''];
  return [name.number, name.title];
}

// Body: 4-byte big-endian fit length, fit image, thumbnail image (both lossless
// WebP or both PNG).
// Header X-Review-Geometry: [width, height, scale, name|null] in PDF points.
export async function readPreparedPage(message) {
  let geometry;
  try { geometry = JSON.parse(message.headers.get('X-Review-Geometry') ?? 'null'); } catch { geometry = null; }
  const [width, height, scale, name] = Array.isArray(geometry) ? geometry : [];
  if (![width, height].every(n => Number.isFinite(n) && n > 0 && n <= 100000) ||
      !Number.isFinite(scale) || scale <= 0 || scale > 16) throw Error('Invalid preview geometry');
  const data = await readBytes(message, 4 + fitLimit + thumbnailLimit);
  require(data.length > 4, 400, 'Incomplete preview');
  const split = 4 + new DataView(data.buffer, data.byteOffset, data.length).getUint32(0);
  require(split < data.length, 400, 'Incomplete preview');
  const fit = data.subarray(4, split), thumb = data.subarray(split);
  if (fit.length > fitLimit || thumb.length > thumbnailLimit) throw Error('Preview exceeds size limit');
  const expected = [Math.ceil(width * scale), Math.ceil(height * scale)];
  const overview = imageSize(fit), small = imageSize(thumb);
  if (overview.format !== small.format) throw Error('Mixed preview formats');
  if (!overview.size.every((n, index) => n === expected[index] && n <= 2048) ||
      !small.size.every(n => n > 0 && n <= 192)) throw Error('Unexpected preview dimensions');
  return { width, height, scale, fit, thumb, name, format: overview.format };
}

export async function savePreparedPage(db, bucket, request, row, pageText) {
  const page = sheetNumber(pageText, row.pages);
  const job = await db.prepare('SELECT stored_bytes FROM review_preview_jobs WHERE revision=?').bind(row.id).first();
  require(job, 404, 'Revision not found');
  const done = () => db.prepare(`SELECT COUNT(*) AS prepared FROM review_prepared_pages WHERE revision=?`).bind(row.id).first('prepared');
  const existing = await db.prepare('SELECT 1 FROM review_prepared_pages WHERE revision=? AND page=?').bind(row.id, page).first();
  if (existing) {
    void request.body?.cancel().catch(() => {});
    return { page, prepared: await done(), total: row.pages };
  }
  let preview;
  try { preview = await readPreparedPage(request); }
  catch (error) {
    if (error?.status) throw error;
    require(false, 422, error.message);
  }
  const { width, height, scale, fit, thumb, name, format } = preview;
  const size = fit.length + thumb.length;
  require(job.stored_bytes + size <= revisionLimit, 413, 'Preview storage limit reached for this PDF');
  const options = { httpMetadata: { contentType: formats[format] } };
  await Promise.all([bucket.put(imageKey(row.id, page, 'fit', format), fit, options),
    bucket.put(imageKey(row.id, page, 'thumb', format), thumb, options)]);
  // Publish geometry only after both images exist. A concurrent upload of the
  // same sheet is ignored; both are renders of the same immutable page.
  await db.batch([
    db.prepare(`INSERT OR IGNORE INTO review_prepared_pages(revision,page,width,height,scale,sheet_number,sheet_title)
      VALUES(?,?,?,?,?,?,?)`).bind(row.id, page, width, height, scale, ...sheetFields(name ?? null)),
    db.prepare('UPDATE review_preview_jobs SET stored_bytes=stored_bytes+? WHERE revision=?').bind(size, row.id),
    db.prepare(`UPDATE review_preview_jobs SET state='ready' WHERE revision=?
      AND (SELECT COUNT(*) FROM review_prepared_pages WHERE revision=?)>=?`).bind(row.id, row.id, row.pages)
  ]);
  return { page, prepared: await done(), total: row.pages };
}
