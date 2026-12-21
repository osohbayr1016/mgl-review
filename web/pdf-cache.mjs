// Keep each opened PDF revision on this computer. Revisions are immutable, so
// after one download every render, zoom, search and reopen reads local disk
// instead of sending range requests to the server.
//
// Access is still authorized: the viewer only asks for a revision after the
// server has returned its manifest to this member. Sign-out clears the cache.

const name = 'mgl-review-pdf-v1';
const indexKey = 'mgl-review-pdf-cache';
const gib = 1024 ** 3;
const downloads = new Map();

const key = id => new URL(`/api/revisions/${id}/original`, location.origin).href;
const supported = () => typeof caches !== 'undefined' && isSecureContext;

function readIndex() {
  try { return JSON.parse(localStorage.getItem(indexKey)) ?? {}; } catch { return {}; }
}
function writeIndex(index) {
  try { localStorage.setItem(indexKey, JSON.stringify(index)); } catch {}
}
function touch(id, bytes) {
  const index = readIndex();
  index[id] = { bytes, used: Date.now() };
  writeIndex(index);
}

// Stay well inside the browser's quota for this site and never above 4 GiB.
async function limit() {
  const quota = (await navigator.storage?.estimate?.().catch(() => null))?.quota ?? 0;
  return Math.max(1 * gib, Math.min(4 * gib, quota * 0.4));
}

async function evict(cache, keepId, incoming) {
  const index = readIndex();
  const allowed = await limit();
  let total = incoming + Object.entries(index).reduce((sum, [id, item]) => sum + (id === keepId ? 0 : item.bytes), 0);
  const oldest = Object.entries(index).filter(([id]) => id !== keepId).sort(([, a], [, b]) => a.used - b.used);
  for (const [id, item] of oldest) {
    if (total <= allowed) break;
    await cache.delete(key(id)).catch(() => {});
    delete index[id];
    total -= item.bytes;
  }
  writeIndex(index);
  return total <= allowed;
}

export async function cachedPDF(id, bytes) {
  if (!supported()) return null;
  try {
    const cache = await caches.open(name);
    const response = await cache.match(key(id));
    if (!response) return null;
    const blob = await response.blob();
    if (blob.size !== bytes) {
      await cache.delete(key(id));
      return null;
    }
    touch(id, bytes);
    return blob;
  } catch { return null; }
}

// Download the whole original once in the background. Resolves to a Blob
// backed by the browser's disk cache, or null when caching is unavailable.
export function downloadPDF(id, bytes, signal) {
  if (!supported() || navigator.connection?.saveData) return Promise.resolve(null);
  let pending = downloads.get(id);
  if (!pending) {
    pending = (async () => {
      const cache = await caches.open(name);
      if (!await evict(cache, id, bytes)) return null;
      void navigator.storage?.persist?.().catch(() => {});
      const response = await fetch(key(id), { signal, cache: 'no-store' });
      const length = response.headers.get('Content-Length');
      if (!response.ok || (length !== null && Number(length) !== bytes)) {
        void response.body?.cancel().catch(() => {});
        return null;
      }
      // Store a copy without the server's no-store policy: Cache Storage is
      // separate from the HTTP cache and is cleared explicitly on sign-out.
      await cache.put(key(id), new Response(response.body, { headers: { 'Content-Type': 'application/pdf' } }));
      // cachedPDF verifies the stored length and discards an incomplete copy.
      return cachedPDF(id, bytes);
    })().catch(() => null).finally(() => downloads.delete(id));
    downloads.set(id, pending);
  }
  return pending;
}

// The uploader already has the exact file: keep it without downloading it again.
export async function storePDF(id, file) {
  if (!supported() || !(file instanceof Blob)) return;
  try {
    const cache = await caches.open(name);
    if (await cache.match(key(id)) || !await evict(cache, id, file.size)) return;
    await cache.put(key(id), new Response(file, { headers: { 'Content-Type': 'application/pdf' } }));
    touch(id, file.size);
  } catch {}
}

export async function clearPDFCache() {
  writeIndex({});
  if (supported()) await caches.delete(name).catch(() => {});
}
