import { digest, idPattern, readBytes, require } from './http.mjs';

const inRange = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;
const intRange = (value, min, max) => Number.isInteger(value) && inRange(value, min, max);

export function renderJob(input, pages) {
  const { page, geometry, scale, region } = input ?? {};
  require(intRange(page, 1, pages) && inRange(scale, 0.0001, 16), 400, 'Invalid render page or scale');
  const { width, height, view, rotation } = geometry ?? {};
  require([width, height].every(value => inRange(value, 0.0001, 100000)) &&
    Array.isArray(view) && view.length === 4 && view.every(value => inRange(value, -1e8, 1e8)) &&
    view[2] > view[0] && view[3] > view[1] && [0, 90, 180, 270].includes(rotation), 400, 'Invalid render geometry');
  const { width: w, height: h, offset } = region ?? {};
  require(Array.isArray(offset) && offset.length === 2 && intRange(w, 1, 2048) && intRange(h, 1, 2048) &&
    intRange(offset[0], 0, Math.ceil(width * scale) - w) &&
    intRange(offset[1], 0, Math.ceil(height * scale) - h), 400, 'Invalid render region');
  return { page, pages, geometry: { width, height, view, rotation }, scale, region: { width: w, height: h, offset } };
}

export async function readRenderJob(request) {
  require(request.headers.get('Content-Type')?.split(';')[0] === 'application/json', 415, 'JSON required');
  const bytes = await readBytes(request, 2048);
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { require(false, 400, 'Invalid render request'); }
}

export async function renderRevision(db, service, request, revision, row, ctx) {
  require(service, 503, 'Native rendering unavailable');
  require(idPattern.test(revision) && row.asset === `revisions/${revision}/original.pdf`, 404, 'Drawing not found');
  const job = renderJob(await readRenderJob(request), row.pages);
  // Use a private Cache API namespace. All access goes through the authorized
  // Pages handler and the outward response is still marked private, no-store.
  const cache = await caches.open('mgl-review-native-pdfium-v1');
  const key = new Request(new URL(`/__render/${revision}/${await digest(JSON.stringify(job))}`, request.url));
  const hit = await cache.match(key).catch(() => undefined);
  if (hit) return new Response(hit.body, { headers: { 'Content-Type': 'image/png' } });
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(55000)]);
  const result = await service.fetch('https://native-render/render', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
    body: JSON.stringify({ revision, bytes: row.bytes, ...job })
  });
  if (!result.ok || result.headers.get('Content-Type') !== 'image/png') {
    void result.body?.cancel().catch(() => {});
    return Response.json({ detail: 'This sheet is temporarily unavailable in the native renderer' },
      { status: result.status === 422 ? 422 : 503, headers: { 'Retry-After': '2' } });
  }
  const image = new Response(result.body, { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=1800' } });
  ctx.waitUntil(cache.put(key, image.clone()).catch(() => {}));
  if (!JSON.parse(row.native_pages ?? '[]').includes(job.page)) {
    ctx.waitUntil(db.prepare('INSERT OR IGNORE INTO native_raster_pages(revision,page) VALUES (?,?)')
      .bind(revision, job.page).run().catch(() => console.warn('Native rendering hint could not be stored')));
  }
  return image;
}
