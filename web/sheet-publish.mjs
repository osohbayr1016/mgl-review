// Publish a revision's sheet overviews from this computer.
//
// Sheets render in parallel in the session's PDFium workers. One extra lane
// keeps them busy while finished sheets are encoded and uploaded. The revision id
// may still be pending (a promise) while the PDF itself uploads: sheets are
// rendered from the local file immediately and sent once the id is known.

const mib = 1024 ** 2;
const previewStorage = 256 * mib;
const sheetLimit = 6 * mib + 256 * 1024;

function delay(ms, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
    signal.addEventListener('abort', abort, { once: true });
  });
}

const retryable = error => error instanceof TypeError || error?.name === 'TimeoutError' ||
  error?.status === 429 || error?.status >= 500;

async function send(api, revision, number, { width, height, scale, name, fit, thumb }, signal) {
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0, fit.size);
  // HTTP headers carry Latin-1 only; escape Mongolian sheet titles in the JSON.
  const geometry = JSON.stringify([width, height, scale, name])
    .replace(/[\u007f-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  for (let wait = 1000; ; wait = Math.min(wait * 2, 10000)) {
    signal.throwIfAborted();
    try {
      return await api(`/revisions/${revision}/prepared/${number}`, { method: 'PUT',
        signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]),
        headers: { 'X-Review-Geometry': geometry, 'Content-Type': 'application/octet-stream' },
        body: new Blob([length, fit, thumb]) });
    } catch (error) {
      signal.throwIfAborted();
      if (!retryable(error)) throw error;
      await delay(wait, signal);
    }
  }
}

/**
 * @param pdf       browser-pdf.mjs module
 * @param api       authorized JSON API helper
 * @param revision  revision id, or a promise of it while the PDF uploads
 * @param stored    { bytes, total_pages, prepared_pages?, preparation_bytes? }
 * @param file      the local PDF, when this computer has it
 * @param refresh   optional () => manifest, to skip sheets another member published
 * @param progress  (ready, total) callback
 */
export async function publishSheets({ pdf, api, revision, stored, file, signal, refresh, progress = () => {} }) {
  const total = stored.total_pages;
  const ready = new Set((stored.prepared_pages ?? []).map(([number]) => number));
  if (total > 0 && ready.size >= total) return;
  // Without the local file the original must be read through the revision.
  const sessionId = typeof revision === 'string' ? revision : file ? 'f'.repeat(32) : await revision;
  const session = pdf.openPreparation(sessionId, stored, file);
  const stop = new AbortController();
  const lane = AbortSignal.any([signal, stop.signal]);
  const queue = Array.from({ length: total }, (_, index) => index + 1).filter(number => !ready.has(number));
  let used = stored.preparation_bytes ?? 0, checked = Date.now();
  progress(ready.size, total);
  async function work() {
    while (queue.length) {
      const number = queue.shift();
      if (refresh && Date.now() - checked > 10000) {
        checked = Date.now();
        const latest = await refresh();
        for (const [done] of latest.prepared_pages ?? []) ready.add(done);
        used = Math.max(used, latest.preparation_bytes ?? 0);
        progress(ready.size, total);
      }
      if (ready.has(number)) continue;
      const remaining = Math.max(1, total - ready.size);
      const budget = Math.min(sheetLimit, Math.floor((previewStorage - used) / remaining));
      const sheet = await session.sheet(number, budget, lane);
      used += sheet.fit.size + sheet.thumb.size;
      const saved = await send(api, await revision, number, sheet, lane);
      ready.add(number);
      progress(Math.max(ready.size, saved?.prepared ?? 0), total);
    }
  }
  try {
    const lanes = Math.min((session.parallel ?? 1) + 1, queue.length);
    await Promise.all(Array.from({ length: lanes }, () => work().catch(error => {
      stop.abort(error);
      throw error;
    })));
  } finally { session.close(); }
}
