import { getDocument, PDFDataRangeTransport, PDFWorker, OPS } from './pdfjs/pdf.min.mjs';
import { PDFRenderLimit, rasterCanvasBytes, SoftwareCanvasFactory } from './pdfjs/render-limits.mjs';
import { nativeTree } from './layer-model.mjs';
import { cachedPDF, downloadPDF, storePDF } from './pdf-cache.mjs';
import { sheetName } from './sheet-names.mjs';
import { imageFormat } from './image-format.mjs';

const vendor = new URL('./pdfjs/', import.meta.url);
const workerURL = new URL('pdf.worker.min.mjs', vendor);
if (document.documentElement.hasAttribute('data-review-embed')) {
  // Previously cached standalone worker responses may lack the iframe's policy.
  workerURL.searchParams.set('embed', '1');
}
const pdfiumURL = new URL('./pdfium-worker.mjs', import.meta.url);
const tileSize = 512;
const rangeSize = 256 * 1024;
const mib = 1024 ** 2;
const inspectBudget = 32 * mib;
const rangeBudget = 128 * mib;
const refreshAt = 48 * mib;
// With the PDF on this computer, keep one parsed document for many sheets.
// Reopening only bounds the worker's memory, not network transfer.
const localPageLimit = 32;
const remotePageLimit = 8;
// The worker keeps every byte it has read; bound that memory on any device.
const localRefreshAt = 4 * refreshAt;
const waiting = [];
const pendingTiles = new Map();
const retainedPages = new WeakMap();
const rasterBatchSide = 4;
let active;
let running = false;
let moving = false;
let idleScheduled = false;
let hiddenTimer;
let pdfium;

function load(source) {
  return getDocument({ ...source, isEvalSupported: false, enableXfa: false, cMapPacked: true,
    enableHWA: false, enableWebGPU: false, CanvasFactory: SoftwareCanvasFactory,
    canvasMaxAreaInBytes: rasterCanvasBytes,
    cMapUrl: new URL('cmaps/', vendor).href, standardFontDataUrl: new URL('standard_fonts/', vendor).href,
    iccUrl: new URL('iccs/', vendor).href, wasmUrl: new URL('wasm/', vendor).href });
}

function openRanges(size, read, budget, expectedPages, signal, prefetchTail = false) {
  const controller = new AbortController();
  const stopped = Promise.withResolvers();
  const stopSignal = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
  let task, port, worker, destroying;
  let requested = 0;
  function startWorker() {
    port = new Worker(workerURL, { type: 'module', name: 'MGL Review PDF' });
    port.addEventListener('error', () => void failed(Error('The PDF worker could not start')), { once: true });
    port.addEventListener('message', ({ data }) => {
      if (typeof data?.reviewPDFLimit === 'string') void failed(new PDFRenderLimit(data.reviewPDFLimit));
    });
    worker = new PDFWorker({ port });
  }
  function start(source) {
    task = load({ ...source, worker });
    return task.promise;
  }
  const failed = error => {
    stopped.reject(error);
    return destroy();
  };
  const abort = () => void failed(stopSignal.reason);
  const destroy = () => {
    stopSignal.removeEventListener('abort', abort);
    controller.abort();
    stopped.reject(controller.signal.reason);
    if (port && !destroying) {
      // A busy PDF worker may be unable to acknowledge cancellation immediately.
      let timer;
      const timeout = new Promise(resolve => { timer = setTimeout(resolve, 750); });
      destroying = Promise.race([task?.destroy().catch(() => {}), timeout]).finally(() => {
        clearTimeout(timer);
        worker?.destroy();
        port.terminate();
      });
    }
    return destroying;
  };
  stopSignal.addEventListener('abort', abort, { once: true });
  const readRange = async (begin, end) => {
    stopSignal.throwIfAborted();
    if (requested + end - begin > budget) {
      throw Error(budget === inspectBudget
        ? 'This PDF needs too much data to validate. Re-export it as a PDF and try again.'
        : 'This sheet exceeds the PDF data limit for this tab. Try opening the original PDF.');
    }
    requested += end - begin;
    return read(begin, end, stopSignal);
  };
  const loading = (async () => {
    stopSignal.throwIfAborted();
    startWorker();
    const initialRead = readRange(0, Math.min(rangeSize, size));
    // Most PDFs store the cross-reference table at the end of the file.
    const tailStart = Math.floor((size - 1) / rangeSize) * rangeSize;
    let tailRead = prefetchTail && tailStart > 0 ? readRange(tailStart, size).catch(() => null) : null;
    const initial = await initialRead;
    stopSignal.throwIfAborted();
    if (initial.byteLength === size) return start({ data: initial });
    const range = new PDFDataRangeTransport(size, initial);
    range.abort = () => controller.abort();
    async function requestedRange(begin, end) {
      if (!tailRead || end !== size || begin < 0 || begin > tailStart) return readRange(begin, end);
      const tail = tailRead;
      tailRead = null;
      const [prefix, prefetched] = await Promise.all([begin < tailStart ? readRange(begin, tailStart) : null, tail]);
      const suffix = prefetched ?? await readRange(tailStart, size);
      if (!prefix) return suffix;
      const bytes = new Uint8Array(end - begin);
      bytes.set(prefix);
      bytes.set(suffix, prefix.length);
      return bytes;
    }
    range.requestDataRange = (begin, end) => {
      requestedRange(begin, end).then(bytes => {
        if (!stopSignal.aborted) range.onDataRange(begin, bytes);
      }).catch(error => { if (!stopSignal.aborted) void failed(error); });
    };
    return start({ range, length: size, rangeChunkSize: rangeSize, disableAutoFetch: true, disableStream: true,
      mglReviewPageCount: expectedPages });
  })().catch(error => {
    void failed(error);
    throw error;
  });
  const promise = Promise.race([loading, stopped.promise]);
  void promise.catch(() => destroy());
  return { promise, destroy, stopped: stopped.promise, get bytesRead() { return requested; },
    get closed() { return stopSignal.aborted; } };
}

const localRange = file => async (begin, end) => new Uint8Array(await file.slice(begin, end).arrayBuffer());

function remoteRange(url, size) {
  const read = async (begin, end, signal) => {
    const response = await fetch(url, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
      headers: { Range: `bytes=${begin}-${end - 1}` }
    });
    if (response.status !== 206 || response.headers.get('Content-Range') !== `bytes ${begin}-${end - 1}/${size}`) {
      void response.body?.cancel().catch(() => {});
      if (response.status === 408 || response.status === 429 || response.status >= 500) {
        throw new DOMException('Could not read this PDF range', 'NetworkError');
      }
      throw Error(response.status === 401 ? 'Sign in again to read this PDF' : 'Could not read this PDF range');
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength !== end - begin) throw Error('Incomplete PDF range');
    return bytes;
  };
  return async (begin, end, signal) => {
    try { return await read(begin, end, signal); }
    catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof TypeError || error.name === 'TimeoutError' || error.name === 'NetworkError')) throw error;
      return read(begin, end, signal);
    }
  };
}

function openRevision(id, stored, file, signal) {
  if (!Number.isSafeInteger(stored.bytes) || stored.bytes <= 0) throw Error('Invalid PDF length');
  const remote = remoteRange(`/api/revisions/${id}/original`, stored.bytes);
  const local = file?.size === stored.bytes ? localRange(file) : null;
  const read = local ? async (begin, end, signal) => {
    try { return await local(begin, end); }
    catch {
      signal.throwIfAborted();
      return remote(begin, end, signal);
    }
  } : remote;
  // Local reads cost nothing, so they are not limited by the network budget.
  return openRanges(stored.bytes, read, local ? Infinity : rangeBudget, stored.total_pages, signal, !local);
}

function useLocalCopy(session, file) {
  if (!file || active !== session || session.file?.size === file.size) return;
  session.file = file;
  // Switch the next document opening from network ranges to the local copy.
  session.sourceChanged = true;
}

async function withDocument(id, page, work, renderingTiles = false) {
  const session = active;
  if (!session || session.id !== id) throw new DOMException('PDF changed', 'AbortError');
  if (!session.copyRequested && session.file?.size !== session.stored.bytes) {
    // Browsing prepared overviews never needs the original. Once a member
    // works with the PDF itself, keep a local copy for every later render.
    session.copyRequested = true;
    void downloadPDF(id, session.stored.bytes).then(copy => useLocalCopy(session, copy));
  }
  // Knowing the next sheet's dimensions doesn't mean its drawing data has been read.
  const newPage = page && (!session.pages.has(page) || (renderingTiles && session.renderedPage !== page));
  const local = session.file?.size === session.stored.bytes;
  const exhausted = local ? session.pages.size >= localPageLimit || session.task?.bytesRead >= localRefreshAt
    : session.task?.bytesRead >= refreshAt || session.pages.size >= remotePageLimit;
  if (!session.task || session.task.closed ||
    (!session.busy && (session.sourceChanged || (newPage && exhausted)))) {
    void session.task?.destroy();
    session.task = openRevision(id, session.stored, session.file);
    session.sourceChanged = false;
    session.pages.clear();
    session.renderedPage = null;
  }
  if (page) session.pages.add(page);
  if (renderingTiles) session.renderedPage = page;
  session.busy++;
  const task = session.task;
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(Error('The PDF sheet took too long to prepare. Try another sheet.'));
      void task.destroy();
    }, 45000);
  });
  try {
    const working = task.promise.then(pdf => {
      if (pdf.numPages !== session.stored.total_pages) throw Error('Stored PDF sheet count does not match the file');
      return work(pdf);
    });
    return await Promise.race([working, task.stopped, timeout]);
  } catch (error) {
    if (error instanceof PDFRenderLimit) void task.destroy();
    throw error;
  } finally {
    clearTimeout(timer);
    session.busy--;
  }
}

function pageSize(page) {
  const viewport = page.getViewport({ scale: 1 });
  const { width, height } = viewport;
  if (![width, height].every(n => Number.isFinite(n) && n > 0 && n <= 100000)) throw Error('Unsupported PDF sheet size');
  return { width, height };
}

export async function inspect(file, signal) {
  const deadline = AbortSignal.timeout(30000);
  const task = openRanges(file.size, localRange(file), inspectBudget, undefined,
    signal ? AbortSignal.any([signal, deadline]) : deadline);
  try {
    const pdf = await task.promise;
    if (pdf.numPages < 1 || pdf.numPages > 200) throw Error('Use a PDF with 1–200 sheets');
    pageSize(await Promise.race([pdf.getPage(1), task.stopped]));
    return pdf.numPages;
  } finally { await task.destroy(); }
}

export async function manifest(id, stored, file) {
  if (active?.id !== id) {
    void active?.task?.destroy();
    active?.tilePool?.close();
    pdfium?.close();
    active = { id, stored, file, task: null, pages: new Set(), limitedPages: new Map(),
      complexPages: new Map(), busy: 0 };
    const session = active;
    if (file?.size === stored.bytes) void storePDF(id, file);
    else {
      // Use this computer's copy when present. Otherwise the first read of
      // the PDF itself (detail zoom, layers, search) fetches it once.
      const local = await cachedPDF(id, stored.bytes);
      if (local) session.file = local;
    }
  }
  const prepared = new Map((stored.prepared_pages ?? []).map(([page, width, height, scale]) =>
    [page, sheetSpec(page, width, height, scale)]));
  return { ...stored, tile_size: tileSize,
    pages: Array.from({ length: stored.total_pages }, (_, index) => prepared.get(index + 1) ?? { page: index + 1 }) };
}

export async function sheet(id, number) {
  const { width, height } = await withDocument(id, number, async pdf => pageSize(await pdf.getPage(number)));
  return sheetSpec(number, width, height);
}

export function pdfLayers(id) {
  return withDocument(id, null, async pdf => nativeTree(await pdf.getOptionalContentConfig()));
}

export function setLayers(id, changes) {
  if (active?.id === id) active.changes = changes.length ? changes : null;
}

async function layerConfig(pdf, changes, intent) {
  const config = await pdf.getOptionalContentConfig({intent});
  for (const [id, style] of changes) config.setVisibility(id, style.visible, false);
  const paints = changes.filter(([,s]) => s.visible && (s.color || s.opacity !== 1));
  if (paints.length) config.reviewStyles = new Map(paints);
  return config;
}

// For output, use the requested visibility explicitly, including PDF print defaults.
export function outputSheet(id, number, canvas, changes, signal) {
  return schedule(() => withDocument(id, number, async pdf => {
    const spec = pageSize(await pdf.getPage(number));
    const scale = Math.min(2, 3072 / Math.max(spec.width,spec.height), Math.sqrt(6000000/(spec.width*spec.height)));
    await render(pdf, number, canvas, scale, signal, null, false, changes);
  },true), signal, true);
}

function sheetSpec(number, width, height, prepared) {
  const overview = Math.min(0.25, 768 / Math.max(width, height));
  const levels = [overview, 0.5, 1, 2, 4, 8, 16].map((scale, id) => {
    const w = Math.ceil(width * scale), h = Math.ceil(height * scale);
    return { id, scale, width: w, height: h, rows: Math.ceil(h / tileSize), cols: Math.ceil(w / tileSize) };
  });
  return { page: number, width, height, levels, prepared };
}

function runNext(idle = false) {
  if (running || waiting.length === 0 || document.hidden) return;
  if (!waiting[0].priority) {
    if (moving) return;
    if (!idle) {
      if (!idleScheduled) {
        idleScheduled = true;
        const runIdle = () => {
          idleScheduled = false;
          runNext(true);
        };
        if (typeof requestIdleCallback === 'function') requestIdleCallback(runIdle, { timeout: 250 });
        else setTimeout(runIdle, 16);
      }
      return;
    }
  }
  const job = waiting.shift();
  job.signal.removeEventListener('abort', job.cancel);
  running = true;
  Promise.resolve().then(job.work).then(job.resolve, job.reject).finally(() => {
    running = false;
    runNext();
  });
}
export function viewportMoving(value) {
  moving = value;
  if (!moving) runNext();
}

document.addEventListener('visibilitychange', () => {
  clearTimeout(hiddenTimer);
  if (document.hidden) {
    hiddenTimer = setTimeout(() => {
      if (!document.hidden) return;
      if (active?.renderedPage) void active.task?.destroy();
      active?.tilePool?.close();
      pdfium?.close();
    }, 4000);
  } else runNext();
});

function schedule(work, signal, priority) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const job = { work, signal, resolve, reject, cancel: () => {
      const index = waiting.indexOf(job);
      if (index !== -1) waiting.splice(index, 1);
      reject(signal.reason);
    } };
    signal.addEventListener('abort', job.cancel, { once: true });
    if (priority) {
      const index = waiting.findIndex(item => !item.priority);
      job.priority = true;
      waiting.splice(index === -1 ? waiting.length : index, 0, job);
    } else waiting.push(job);
    runNext();
  });
}

async function render(pdf, number, canvas, scale, signal, clip, retain = false, changes = null, report) {
  const page = await pdf.getPage(number);
  signal.throwIfAborted();
  if (retain && retainedPages.get(pdf) !== page) {
    retainedPages.get(pdf)?.cleanup();
    retainedPages.set(pdf, page);
  }
  const viewport = page.getViewport({ scale: scale ?? clip.size / Math.max(...Object.values(pageSize(page))) });
  canvas.width = clip?.width ?? Math.max(1, Math.ceil(viewport.width));
  canvas.height = clip?.height ?? Math.max(1, Math.ceil(viewport.height));
  const task = page.render({ canvas, viewport, background: '#fff',
    optionalContentConfigPromise:changes ? layerConfig(pdf, changes, 'display') : null,
    transform: clip?.offset ? [1, 0, 0, 1, -clip.offset[0], -clip.offset[1]] : null });
  if (report) task.onReviewProgress = report;
  const cancel = () => task.cancel();
  signal.addEventListener('abort', cancel, { once: true });
  try { await task.promise; }
  finally {
    signal.removeEventListener('abort', cancel);
    if (retainedPages.get(pdf) !== page) page.cleanup();
  }
}

function pdfiumWorker(id) {
  if (pdfium?.id === id) return pdfium;
  pdfium?.close();
  const created = pdfium = createPdfium(id, () => { if (pdfium === created) pdfium = null; });
  return created;
}

// A PDFium WASM worker. The viewer shares one; a preparation session owns its own.
function createPdfium(id, closed = () => {}) {
  const worker = new Worker(pdfiumURL, { type: 'module', name: 'MGL Review PDFium' });
  let idle, rejectActive;
  const close = (reason = new DOMException('PDF render stopped', 'AbortError')) => {
    clearTimeout(idle);
    worker.terminate();
    rejectActive?.(reason);
    closed();
  };
  return { id, close, request: (data, signal) => {
    signal.throwIfAborted();
    clearTimeout(idle);
    return new Promise((resolve, reject) => {
      rejectActive = reject;
      const abort = () => close(signal.reason);
      const timer = setTimeout(() => close(new PDFRenderLimit('alternate renderer time')), 20000);
      signal.addEventListener('abort', abort, { once: true });
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        rejectActive = null;
      };
      rejectActive = error => { finish(); reject(error); };
      worker.onerror = () => close(new PDFRenderLimit('alternate renderer availability'));
      worker.onmessage = ({ data: result }) => {
        if (result.error) {
          const error = result.resource ? new PDFRenderLimit(result.resource) : Error(result.error);
          close(error);
          return;
        }
        finish();
        idle = setTimeout(close, 12000);
        resolve(result.pixels);
      };
      try { worker.postMessage(data); }
      catch (error) { close(error); }
    });
  } };
}

function rasterRegion(geometry, scale, clip) {
  scale ??= clip.size / Math.max(geometry.width, geometry.height);
  const region = clip?.offset ? clip : { offset: [0, 0],
    width: Math.ceil(geometry.width * scale), height: Math.ceil(geometry.height * scale) };
  return { scale, region };
}

// Zoomed detail tiles render in a small pool of PDFium WASM workers, several
// tile groups at once on separate cores and never on the page's main thread.
// Overviews are PDFium renders too, so overview and detail look alike. PDF.js
// still renders custom layer styles and any sheet PDFium declines.
const tileWorkerCount = Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 2) - 1,
  (navigator.deviceMemory ?? 8) >= 4 ? 3 : 1));
const tileGroupsPerWorker = 64;
const tileIdleClose = 60000;

function tilePool(session) {
  if (session.tilePool) return session.tilePool;
  const slots = Array.from({ length: tileWorkerCount }, () => ({ worker: null, used: 0, busy: false, local: false }));
  const queue = [];
  let idle;
  const local = () => session.file?.size === session.stored.bytes;
  const retire = slot => { slot.worker?.terminate(); slot.worker = null; };
  function run(slot, job) {
    slot.busy = true;
    // A fresh worker resets PDFium's read budget and picks up a local copy.
    if (!slot.worker || slot.used >= tileGroupsPerWorker || slot.local !== local()) {
      retire(slot);
      slot.worker = new Worker(pdfiumURL, { type: 'module', name: 'MGL Review PDFium tiles' });
      slot.used = 0;
      slot.local = local();
    }
    slot.used++;
    const worker = slot.worker;
    let timer;
    const finish = (error, pixels) => {
      clearTimeout(timer);
      worker.onmessage = worker.onerror = null;
      slot.busy = false;
      if (error) job.reject(error); else job.resolve(pixels);
      pump();
    };
    timer = setTimeout(() => { retire(slot); finish(new PDFRenderLimit('alternate renderer time')); }, 20000);
    worker.onerror = () => { retire(slot); finish(new PDFRenderLimit('alternate renderer availability')); };
    worker.onmessage = ({ data }) => {
      if (!data.error) return finish(null, data.pixels);
      retire(slot);
      finish(data.resource ? new PDFRenderLimit(data.resource) : Error(data.error));
    };
    const { id, stored, file } = session;
    worker.postMessage({ ...job.request, source: { url: `/api/revisions/${encodeURIComponent(id)}/original`,
      size: stored.bytes, pages: stored.total_pages, file: local() ? file : null } });
  }
  function pump() {
    clearTimeout(idle);
    for (const slot of slots) {
      if (slot.busy) continue;
      // Panning cancels queued tiles; a group already rendering finishes quickly.
      for (let index = queue.length - 1; index >= 0; index--) {
        if (!queue[index].signal.aborted) continue;
        const [cancelled] = queue.splice(index, 1);
        cancelled.reject(cancelled.signal.reason);
      }
      if (!queue.length) break;
      const index = Math.max(0, queue.findIndex(job => job.foreground));
      run(slot, queue.splice(index, 1)[0]);
    }
    if (!queue.length && slots.every(slot => !slot.busy)) idle = setTimeout(close, tileIdleClose);
  }
  function close() {
    clearTimeout(idle);
    for (const slot of slots) if (!slot.busy) retire(slot);
    for (const job of queue.splice(0)) job.reject(new DOMException('PDF tiles stopped', 'AbortError'));
  }
  return session.tilePool = {
    close,
    render(request, foreground, signal) {
      signal.throwIfAborted();
      return new Promise((resolve, reject) => {
        queue.push({ request, foreground, signal, resolve, reject });
        pump();
      });
    }
  };
}

// Render one tile region with the pool, from the stored sheet size.
async function renderPooledRegion(session, page, canvas, scale, clip, foreground, signal) {
  const entry = session.stored.prepared_pages?.find(([number]) => number === page);
  if (!entry) throw Error('Sheet size unavailable');
  if (!session.copyRequested && session.file?.size !== session.stored.bytes) {
    session.copyRequested = true;
    void downloadPDF(session.id, session.stored.bytes).then(copy => useLocalCopy(session, copy));
  }
  const request = { page, geometry: { width: entry[1], height: entry[2] }, scale, clip };
  let pixels;
  for (let attempt = 0; ; attempt++) {
    try { pixels = await tilePool(session).render(request, foreground, signal); break; }
    catch (error) {
      // A fresh worker has a new read budget; retry that limit once.
      if (attempt || !(error instanceof PDFRenderLimit) || error.resource !== 'PDF data') throw error;
    }
  }
  signal.throwIfAborted();
  canvas.width = clip.width;
  canvas.height = clip.height;
  canvas.getContext('2d', { alpha: false, willReadFrequently: true })
    .putImageData(new ImageData(new Uint8ClampedArray(pixels), clip.width, clip.height), 0, 0);
}

async function renderWithPDFium(pdfiumFor, id, stored, file, page, geometry, canvas, scale, signal, clip) {
  const raster = rasterRegion(geometry, scale, clip);
  const source = { url: `/api/revisions/${encodeURIComponent(id)}/original`, size: stored.bytes,
    pages: stored.total_pages, file: file?.size === stored.bytes ? file : null };
  const pixels = await pdfiumFor(id).request({ source, page, geometry, scale: raster.scale, clip: raster.region }, signal);
  signal.throwIfAborted();
  const { region } = raster;
  canvas.width = region.width;
  canvas.height = region.height;
  canvas.getContext('2d', { alpha: false, willReadFrequently: true })
    .putImageData(new ImageData(new Uint8ClampedArray(pixels), region.width, region.height), 0, 0);
}

// Everything renders on this computer: PDF.js first, then the PDFium WASM
// worker for sheets whose drawing is too complex for PDF.js.
async function withPageRenderer(id, page, signal, work, { stored, tiles = false, foreground = false, progress } = {}) {
  const session = active?.id === id ? active : null;
  stored = session?.stored ?? stored;
  if (!stored) {
    if (tiles) throw new DOMException('PDF changed', 'AbortError');
    return null;
  }
  // Reserve the two ends for setup and display. No clock drives the fill.
  // An opaque render stays at the last completed step until pixels arrive.
  const report = progress && (fraction => progress(0.02 + 0.96 * fraction));
  function paint(draw) {
    progress?.(0.02);
    return work(draw);
  }
  // The PDFium fallback is fixed to the source layer state. Never show its
  // pixels as the result of a custom visibility request.
  const changes = session?.changes;
  if (changes) return withDocument(id, page, pdf => paint((canvas, scale, clip, retain) =>
    render(pdf, page, canvas, scale, signal, clip, retain, changes, report)), foreground);
  let geometry = session?.complexPages.get(page);
  if (!geometry) {
    let task, sheet;
    const draw = async pdf => {
      sheet = await pdf.getPage(page);
      return paint((canvas, scale, clip, retain) => render(pdf, page, canvas, scale, signal, clip, retain, null, report));
    };
    try {
      if (session) {
        const limit = session.limitedPages.get(page);
        if (limit) throw limit;
        return await withDocument(id, page, draw, foreground);
      }
      task = openRevision(id, stored, null, AbortSignal.any([signal, AbortSignal.timeout(45000)]));
      const pdf = await task.promise;
      if (pdf.numPages !== stored.total_pages) throw Error('Stored PDF sheet count does not match the file');
      return await Promise.race([draw(pdf), task.stopped]);
    } catch (error) {
      if (!(error instanceof PDFRenderLimit) || !sheet) throw error;
      if (error.resource !== 'drawing complexity') {
        session?.limitedPages.set(page, error);
        throw error;
      }
      geometry = { ...pageSize(sheet), view: sheet.view, rotation: sheet.rotate };
      session?.complexPages.set(page, geometry);
    } finally { await task?.destroy(); }
  }
  signal.throwIfAborted();
  if (session && active !== session) throw new DOMException('PDF changed', 'AbortError');
  return paint(async (canvas, scale, clip) => {
    try { return await renderWithPDFium(pdfiumWorker, id, stored, session?.file, page, geometry, canvas, scale, signal, clip); }
    catch (error) {
      if (error instanceof PDFRenderLimit) session?.limitedPages.set(page, error);
      throw error;
    }
  });
}

function tileRegion(level, x, y) {
  const left = x * tileSize, top = y * tileSize;
  return { left, top, right: Math.min(left + tileSize, level.width), bottom: Math.min(top + tileSize, level.height) };
}

async function renderTileGroup(renderRegion, scale, group, signal) {
  const needed = group.filter(job => !job.signal.aborted);
  signal.throwIfAborted();
  const left = Math.min(...needed.map(job => job.region.left));
  const top = Math.min(...needed.map(job => job.region.top));
  const right = Math.max(...needed.map(job => job.region.right));
  const bottom = Math.max(...needed.map(job => job.region.bottom));
  const clip = { offset: [left, top], width: right - left, height: bottom - top };
  const retain = needed.some(job => job.foreground);
  if (needed.length === 1) return renderRegion(needed[0].canvas, scale, clip, retain);

  // Replay the PDF drawing operations once for this region, then copy exact tile pixels.
  const region = document.createElement('canvas');
  try {
    await renderRegion(region, scale, clip, retain);
    for (const job of needed) {
      if (job.signal.aborted) continue;
      const { canvas, region: tile } = job;
      canvas.width = tile.right - tile.left;
      canvas.height = tile.bottom - tile.top;
      canvas.getContext('2d', { alpha: false, willReadFrequently: true }).drawImage(region, tile.left - left, tile.top - top,
        canvas.width, canvas.height, 0, 0, canvas.width, canvas.height);
    }
  } finally { region.width = region.height = 0; }
}

async function flushTiles(key, id, page, level, group) {
  pendingTiles.delete(key);
  const controller = new AbortController();
  const cancel = () => {
    if (group.every(job => job.signal.aborted)) controller.abort();
  };
  for (const job of group) job.signal.addEventListener('abort', cancel, { once: true });
  cancel();
  const foreground = group.some(job => job.foreground && !job.signal.aborted);
  const progress = group.some(job => job.progress) ? fraction => {
    for (const job of group) if (!job.signal.aborted) job.progress?.(fraction);
  } : undefined;
  const withPdfjs = () => schedule(() => withPageRenderer(id, page, controller.signal,
    draw => renderTileGroup(draw, level.scale, group, controller.signal), { tiles: true, foreground, progress }),
  controller.signal, foreground);
  const session = active?.id === id ? active : null;
  try {
    if (session && !session.changes && !session.pdfjsTiles?.has(page)) {
      try {
        progress?.(0.02);
        await renderTileGroup((canvas, scale, clip) =>
          renderPooledRegion(session, page, canvas, scale, clip, foreground, controller.signal),
        level.scale, group, controller.signal);
      } catch (error) {
        if (controller.signal.aborted || error?.name === 'AbortError') throw error;
        // PDF.js renders any sheet PDFium declines, for the rest of this session.
        (session.pdfjsTiles ??= new Set()).add(page);
        await withPdfjs();
      }
    } else await withPdfjs();
    for (const job of group) {
      if (job.signal.aborted) job.reject(job.signal.reason);
      else job.resolve();
    }
  } catch (error) {
    for (const job of group) job.reject(job.signal.aborted ? job.signal.reason : error);
  } finally {
    for (const job of group) job.signal.removeEventListener('abort', cancel);
  }
}

export function tile(id, page, level, x, y, canvas, signal, foreground = true, batch, progress) {
  signal.throwIfAborted();
  const bx = batch?.x0 ?? 0, by = batch?.y0 ?? 0;
  const key = `${id}/${page}/${level.id}/${bx}_${by}/${Math.floor((x - bx) / rasterBatchSide)}_${Math.floor((y - by) / rasterBatchSide)}`;
  return new Promise((resolve, reject) => {
    let group = pendingTiles.get(key);
    if (!group) {
      group = [];
      pendingTiles.set(key, group);
      queueMicrotask(() => void flushTiles(key, id, page, level, group));
    }
    group.push({ region: tileRegion(level, x, y), canvas, signal, resolve, reject, foreground, progress });
  });
}

async function displayPreview(blob, image, signal) {
  signal.throwIfAborted();
  if (!blob) throw Error('Could not render sheet preview');
  const url = URL.createObjectURL(blob);
  try { image.src = url; await image.decode(); }
  finally { URL.revokeObjectURL(url); }
}

export async function thumbnailFromTiles({ width, height }, tiles, image, signal) {
  const blob = await schedule(() => {
    if (tiles.some(tile => !tile.width)) return null;
    const scale = 160 / Math.max(width, height);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.ceil(width * scale));
    canvas.height = Math.max(1, Math.ceil(height * scale));
    const context = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    for (const tile of tiles) {
      const { left, top, width, height } = tile.style;
      context.drawImage(tile, ...[left, top, width, height].map(value => parseFloat(value) * scale));
    }
    return new Promise(resolve => canvas.toBlob(resolve));
  }, signal, false);
  if (!blob) return false;
  await displayPreview(blob, image, signal);
  return true;
}

export async function preview(id, page, size, image, signal, stored, progress) {
  const blob = await schedule(async () => {
    const canvas = document.createElement('canvas');
    try {
      return await withPageRenderer(id, page, signal, async draw => {
        await draw(canvas, null, { size });
        signal.throwIfAborted();
        progress?.(0.98);
        return new Promise(resolve => canvas.toBlob(resolve));
      }, { stored, progress });
    } finally {
      canvas.width = canvas.height = 0;
    }
  }, signal, Boolean(image) && size > 320);
  // Background copies return compressed bytes to the encoder, after visible tiles.
  if (!image) {
    if (!blob) throw Error('Could not render this review sheet.');
    return blob;
  }
  await displayPreview(blob, image, signal);
}

function canvasBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(Error('Could not encode sheet preview')), type, quality));
}

// Lossless WebP is 3–8× smaller than PNG for drawings, so overviews upload and
// open faster. Chromium encodes WebP at quality 1 losslessly (VP8L); browsers
// that cannot, or that encode lossy WebP, use PNG.
let losslessWebP;
function supportsLosslessWebP() {
  return losslessWebP ??= (async () => {
    const probe = document.createElement('canvas');
    probe.width = probe.height = 2;
    const blob = await canvasBlob(probe, 'image/webp', 1).catch(() => null);
    if (blob?.type !== 'image/webp') return false;
    return imageFormat(new Uint8Array(await blob.arrayBuffer()))?.format === 'webp';
  })();
}

async function imageBlob(canvas) {
  return await supportsLosslessWebP() ? canvasBlob(canvas, 'image/webp', 1) : canvasBlob(canvas, 'image/png');
}

async function thumbnailBlob(canvas) {
  const ratio = Math.min(1, 192 / Math.max(canvas.width, canvas.height));
  const width = Math.max(1, Math.round(canvas.width * ratio)), height = Math.max(1, Math.round(canvas.height * ratio));
  const bitmap = await createImageBitmap(canvas, { resizeWidth: width, resizeHeight: height, resizeQuality: 'high' });
  const small = document.createElement('canvas');
  try {
    small.width = width;
    small.height = height;
    small.getContext('2d', { alpha: false }).drawImage(bitmap, 0, 0);
    return await imageBlob(small);
  } finally {
    bitmap.close();
    small.width = small.height = 0;
  }
}

// Same overview sizes the former server renderer used: the largest side that
// fits this sheet's share of the revision's preview storage.
const preparedSides = [2048, 1536, 1024, 768, 512, 256];

// Prepare sheet overviews, thumbnails and title-block labels without touching
// the viewer's open document or render queue, so preparation can run during
// an upload or while another drawing is open.
//
// PDF.js (one worker) reads each sheet's geometry and title-block text. A pool
// of PDFium WASM workers rasterizes the overviews in parallel, entirely off the
// main thread: on a 20-thread workstation a heavy A1 sheet took 87 ms in one
// PDFium worker against 207 ms with PDF.js, and four workers shared the work.
// The former server renderer was PDFium too, so overviews look as before.
// PDF.js renders any sheet PDFium cannot.
//
// `file` is the uploader's local PDF. Without it the session uses this
// computer's cached copy or, failing that, reads the authorized original.
const pdfiumSheetsPerWorker = 12;
export const preparationWorkers = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 2,
  (navigator.deviceMemory ?? 8) >= 4 ? 4 : 1));

export function openPreparation(id, stored, file) {
  let source = file?.size === stored.bytes ? file : null;
  let lookup = source ? null : undefined;
  let task, opened = 0, switched = false, closed = false, lock = Promise.resolve(), fallbackPdfium;
  const metadata = new Map();
  const exclusive = work => {
    const next = lock.then(() => {
      if (closed) throw new DOMException('Preparation closed', 'AbortError');
      return work();
    });
    lock = next.catch(() => {});
    return next;
  };
  async function localSource() {
    if (lookup === undefined) {
      lookup = cachedPDF(id, stored.bytes);
      source = await lookup;
      if (!source) void downloadPDF(id, stored.bytes).then(copy => {
        if (copy && !closed) { source = copy; switched = true; }
      });
    }
    await lookup;
  }
  async function documentForSheet() {
    await localSource();
    const local = source?.size === stored.bytes;
    const exhausted = local ? opened >= localPageLimit || task?.bytesRead >= localRefreshAt
      : opened >= remotePageLimit || task?.bytesRead >= refreshAt;
    if (!task || task.closed || switched || exhausted) {
      void task?.destroy();
      task = openRevision(id, stored, source);
      opened = 0;
      switched = false;
    }
    opened++;
    const pdf = await Promise.race([task.promise, task.stopped]);
    if (pdf.numPages !== stored.total_pages) throw Error('Stored PDF sheet count does not match the file');
    return pdf;
  }
  // Geometry in PDF.js review coordinates, plus the sheet number and title.
  function sheetMetadata(number, signal) {
    if (!metadata.has(number)) metadata.set(number, exclusive(async () => {
      signal.throwIfAborted();
      const page = await (await documentForSheet()).getPage(number);
      let name = null;
      try { name = sheetName(page.getViewport({ scale: 1 }), (await page.getTextContent()).items); }
      catch { signal.throwIfAborted(); }
      return { ...pageSize(page), view: page.view, rotation: page.rotate, name };
    }));
    const pending = metadata.get(number);
    pending.catch(() => metadata.delete(number));
    return pending;
  }

  const slots = Array.from({ length: preparationWorkers }, () => ({ worker: null, used: 0, busy: false }));
  const waiting = [];
  function release(slot) {
    slot.busy = false;
    waiting.shift()?.();
  }
  async function acquire(signal) {
    for (;;) {
      signal.throwIfAborted();
      const slot = slots.find(item => !item.busy);
      if (slot) { slot.busy = true; return slot; }
      await new Promise(resume => waiting.push(resume));
    }
  }
  async function renderWithPool(number, meta, scale, canvas, signal) {
    await localSource();
    const raster = rasterRegion(meta, scale, null);
    const request = { page: number, geometry: { width: meta.width, height: meta.height, view: meta.view, rotation: meta.rotation },
      scale: raster.scale, clip: raster.region, source: { url: `/api/revisions/${encodeURIComponent(id)}/original`,
        size: stored.bytes, pages: stored.total_pages, file: source?.size === stored.bytes ? source : null } };
    const slot = await acquire(signal);
    try {
      for (let attempt = 0; ; attempt++) {
        // Each PDFium worker has its own read budget; a fresh one resets it.
        if (!slot.worker || slot.used >= pdfiumSheetsPerWorker) {
          slot.worker?.close();
          const worker = createPdfium(id, () => { if (slot.worker === worker) slot.worker = null; });
          slot.worker = worker;
          slot.used = 0;
        }
        slot.used++;
        try {
          const pixels = await slot.worker.request(request, signal);
          canvas.width = raster.region.width;
          canvas.height = raster.region.height;
          canvas.getContext('2d', { alpha: false })
            .putImageData(new ImageData(new Uint8ClampedArray(pixels), raster.region.width, raster.region.height), 0, 0);
          return;
        } catch (error) {
          signal.throwIfAborted();
          if (attempt > 0 || !(error instanceof PDFRenderLimit) || error.resource !== 'PDF data') throw error;
          slot.used = pdfiumSheetsPerWorker;
        }
      }
    } finally { release(slot); }
  }
  // PDF.js, then its own PDFium worker for drawings too complex for PDF.js.
  function renderWithPdfjs(number, meta, scale, canvas, signal) {
    return exclusive(async () => {
      const pdf = await documentForSheet();
      try { await render(pdf, number, canvas, scale, signal, null); }
      catch (error) {
        if (!(error instanceof PDFRenderLimit) || error.resource !== 'drawing complexity') throw error;
        fallbackPdfium ??= createPdfium(id, () => { fallbackPdfium = null; });
        await renderWithPDFium(() => fallbackPdfium, id, stored, source, number, meta, canvas, scale, signal, null);
      }
    });
  }
  async function sheet(number, budget, signal) {
    const meta = await sheetMetadata(number, signal);
    let limit;
    for (const side of preparedSides) {
      const scale = Math.min(16, (side - 0.000001) / Math.max(meta.width, meta.height));
      const canvas = document.createElement('canvas');
      const timed = AbortSignal.any([signal, AbortSignal.timeout(60000)]);
      try {
        try { await renderWithPool(number, meta, scale, canvas, timed); }
        catch (error) {
          signal.throwIfAborted();
          try { await renderWithPdfjs(number, meta, scale, canvas, timed); }
          catch (fallback) {
            // A smaller overview needs less canvas and decoding memory.
            if (!(fallback instanceof PDFRenderLimit)) throw fallback;
            limit = fallback;
            continue;
          }
        }
        signal.throwIfAborted();
        if (canvas.width !== Math.ceil(meta.width * scale) || canvas.height !== Math.ceil(meta.height * scale)) {
          throw Error('Unexpected sheet preview size');
        }
        const [fit, thumb] = await Promise.all([imageBlob(canvas), thumbnailBlob(canvas)]);
        if (fit.size + thumb.size <= budget) return { width: meta.width, height: meta.height, scale, name: meta.name, fit, thumb };
      } finally { canvas.width = canvas.height = 0; }
    }
    throw limit ?? Error(`Sheet ${number} is too detailed to prepare. Download the original PDF.`);
  }
  function close() {
    closed = true;
    void task?.destroy();
    fallbackPdfium?.close();
    for (const slot of slots) slot.worker?.close();
    for (const resume of waiting.splice(0)) resume();
  }
  return { sheet, close, parallel: preparationWorkers };
}

export async function dimensionReferences(id, number, signal) {
  const {readDimensionReferences} = await import('./pdf-dimensions.mjs');
  return schedule(() => {
    const session = active;
    if (session?.id !== id || session.limitedPages.has(number) || session.complexPages.has(number)) return [];
    return withDocument(id, number, async pdf => {
      const page = await pdf.getPage(number);
      const config = await layerConfig(pdf, session.changes ?? [], 'display');
      return readDimensionReferences(page, OPS, config, signal);
    });
  }, signal, true);
}

// Reuse the authorized range session even on older revisions without indexed
// sheet names. Retain only the short labels, never the page's text content.
export async function revitLabel(id,number,signal) {
  const session=active;
  if (session?.id!==id) return;
  const labels=session.revitLabels ??= new Map();
  if (labels.has(number)) return labels.get(number);
  const {readRevitLabel}=await import('./revit-title.mjs');
  signal.throwIfAborted();
  return withDocument(id,number,async pdf=>{
    const page=await pdf.getPage(number);
    const text=await page.getTextContent();
    signal.throwIfAborted();
    const label=readRevitLabel(page.getViewport({scale:1}),text.items);
    labels.set(number,label);
    return label;
  });
}

export async function pickObject(id, number, point, scale, signal) {
  const {pickPDFObject} = await import('./pdf-pick.mjs');
  return schedule(async () => {
    const session=active;
    if (!session || session.id!==id) throw new DOMException('PDF changed','AbortError');
    // Re-decoding a tiled scan after a hard worker limit would destroy the
    // range session on every click. Keep this separate from rendering limits.
    if (session.rasterPicks?.has(number)) return {raster:true};
    try {
      return await withDocument(id, number, async pdf => {
        const page = await pdf.getPage(number);
        const config = await layerConfig(pdf, session.changes ?? [], 'display');
        return pickPDFObject(page, OPS, config, point, scale, signal);
      });
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof PDFRenderLimit)) throw error;
      (session.rasterPicks ??= new Set()).add(number);
      return {raster:true};
    }
  }, signal, true);
}

export async function search(id, value) {
  const query = value.trim();
  if (!query || query.length > 200) throw Error('Enter a search term of 1–200 characters');
  const normalized = query.toLowerCase();
  const count = active?.id === id ? active.stored.total_pages : 0;
  const matches = [];
  const signal = new AbortController().signal;
  for (let number = 1; number <= count && matches.length < 100; number++) {
    const text = await schedule(() => withDocument(id, number, async pdf => {
      const page = await pdf.getPage(number);
      return (await page.getTextContent()).items.map(item => item.str ?? '').join(' ');
    }), signal, false);
    const offset = text.toLowerCase().indexOf(normalized);
    if (offset !== -1) matches.push({ page: number, snippet: text.slice(Math.max(0, offset - 40), offset + query.length + 60) });
  }
  return { indexed: true, matches };
}
