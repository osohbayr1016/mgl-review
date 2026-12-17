import { getDocument, PDFDataRangeTransport, PDFWorker, OPS } from './pdfjs/pdf.min.mjs';
import { PDFRenderLimit, rasterCanvasBytes, SoftwareCanvasFactory } from './pdfjs/render-limits.mjs';
import { nativeTree } from './layer-model.mjs';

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
  return openRanges(stored.bytes, read, rangeBudget, stored.total_pages, signal, !local);
}

async function withDocument(id, page, work, renderingTiles = false) {
  const session = active;
  if (!session || session.id !== id) throw new DOMException('PDF changed', 'AbortError');
  // Knowing the next sheet's dimensions doesn't mean its drawing data has been read.
  const newPage = page && (!session.pages.has(page) || (renderingTiles && session.renderedPage !== page));
  if (!session.task || session.task.closed ||
    (!session.busy && newPage && (session.task.bytesRead >= refreshAt || session.pages.size >= 8))) {
    void session.task?.destroy();
    session.task = openRevision(id, session.stored, session.file);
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
    pdfium?.close();
    active = { id, stored, file, task: null, pages: new Set(), limitedPages: new Map(),
      complexPages: new Map(), nativePages: new Map(), busy: 0 };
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
  const worker = new Worker(pdfiumURL, { type: 'module', name: 'MGL Review PDFium' });
  let idle, rejectActive;
  const close = (reason = new DOMException('PDF render stopped', 'AbortError')) => {
    clearTimeout(idle);
    worker.terminate();
    rejectActive?.(reason);
    if (pdfium?.close === close) pdfium = null;
  };
  pdfium = { id, close, request: (data, signal) => {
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
  return pdfium;
}

function rasterRegion(geometry, scale, clip) {
  scale ??= clip.size / Math.max(geometry.width, geometry.height);
  const region = clip.offset ? clip : { offset: [0, 0],
    width: Math.ceil(geometry.width * scale), height: Math.ceil(geometry.height * scale) };
  return { scale, region };
}

class NativeRetry extends Error {
  constructor(previous, retryAfter) {
    super('High-resolution rendering is temporarily unavailable.');
    const now = Date.now();
    const requested = /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - now;
    this.delay = Math.min(30000, (previous?.delay ?? 500) * 2);
    this.until = now + Math.max(this.delay, Number.isFinite(requested) ? requested : 0) + Math.random() * 250;
  }

  wait(signal) {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const abort = () => { clearTimeout(timer); reject(signal.reason); };
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', abort);
        resolve();
      }, Math.min(2147483647, Math.ceil(this.until - Date.now())));
      signal.addEventListener('abort', abort, { once: true });
    });
  }
}

async function renderNative(id, page, geometry, canvas, scale, signal, clip, session, report) {
  // All viewport batches for this revision share the server's cooldown, even
  // when panning replaces every pending tile with a new group.
  const retry = session?.nativeRetry;
  if (retry && Date.now() < retry.until) throw retry;
  const raster = rasterRegion(geometry, scale, clip);
  let blob;
  try {
    const response = await fetch(`/api/revisions/${encodeURIComponent(id)}/raster`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-MGL-Review': '1' },
      signal: AbortSignal.any([signal, AbortSignal.timeout(56000)]),
      body: JSON.stringify({ page, geometry, ...raster })
    });
    if (!response.ok || response.headers.get('Content-Type') !== 'image/png') {
      void response.body?.cancel().catch(() => {});
      if (response.status === 401) throw Error('Sign in again to read this PDF');
      if (response.status === 408 || response.status === 429 || response.status >= 500) {
        throw new NativeRetry(retry, response.headers.get('Retry-After'));
      }
      return false;
    }
    const length = Number(response.headers.get('Content-Length'));
    if (report && length > 0 && response.body && !response.headers.has('Content-Encoding')) {
      let received = 0;
      const measured = response.body.pipeThrough(new TransformStream({
        transform(chunk, controller) {
          received += chunk.byteLength;
          report(Math.min(1, received / length));
          controller.enqueue(chunk);
        }
      }));
      blob = await new Response(measured, { headers: { 'Content-Type': 'image/png' } }).blob();
    } else blob = await response.blob();
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof TypeError || error.name === 'TimeoutError' || error.name === 'NetworkError') {
      throw new NativeRetry(retry);
    }
    throw error;
  }
  if (session) session.nativeRetry = null;
  const bitmap = await createImageBitmap(blob);
  try {
    signal.throwIfAborted();
    const { width, height } = raster.region;
    if (bitmap.width !== width || bitmap.height !== height) throw Error('Unexpected native tile size');
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d', { alpha: false }).drawImage(bitmap, 0, 0);
    return true;
  } finally { bitmap.close(); }
}

async function renderWithPDFium(id, stored, file, page, geometry, canvas, scale, signal, clip) {
  const raster = rasterRegion(geometry, scale, clip);
  const source = { url: `/api/revisions/${encodeURIComponent(id)}/original`, size: stored.bytes,
    pages: stored.total_pages, file: file?.size === stored.bytes ? file : null };
  const pixels = await pdfiumWorker(id).request({ source, page, geometry, scale: raster.scale, clip: raster.region }, signal);
  signal.throwIfAborted();
  const { region } = raster;
  canvas.width = region.width;
  canvas.height = region.height;
  canvas.getContext('2d', { alpha: false, willReadFrequently: true })
    .putImageData(new ImageData(new Uint8ClampedArray(pixels), region.width, region.height), 0, 0);
}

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
  // Prepared PNGs and both PDFium fallbacks are fixed to the source layer state.
  // Never show those pixels as the result of a custom visibility request.
  const changes = session?.changes;
  if (changes) return withDocument(id, page, pdf => paint((canvas, scale, clip, retain) =>
    render(pdf, page, canvas, scale, signal, clip, retain, changes, report)), foreground);
  const knownNative = session?.nativePages.get(page);
  const serverHint = stored.native_pages?.includes(page) === true;
  let geometry = knownNative?.geometry ?? session?.complexPages.get(page);
  let browserLimit = knownNative?.browserLimit;
  if (!geometry) {
    let task, sheet;
    const draw = async pdf => {
      sheet = await pdf.getPage(page);
      if (serverHint) {
        geometry = { ...pageSize(sheet), view: sheet.view, rotation: sheet.rotate };
        return null;
      }
      return paint((canvas, scale, clip, retain) => render(pdf, page, canvas, scale, signal, clip, retain, null, report));
    };
    try {
      let result;
      if (session) {
        const limit = session.limitedPages.get(page);
        if (limit) throw limit;
        result = await withDocument(id, page, draw, foreground && !serverHint);
      } else {
        task = openRevision(id, stored, null, AbortSignal.any([signal, AbortSignal.timeout(45000)]));
        const pdf = await task.promise;
        if (pdf.numPages !== stored.total_pages) throw Error('Stored PDF sheet count does not match the file');
        result = await Promise.race([draw(pdf), task.stopped]);
      }
      if (!serverHint) return result;
    } catch (error) {
      if (!(error instanceof PDFRenderLimit) || !sheet) throw error;
      geometry = { ...pageSize(sheet), view: sheet.view, rotation: sheet.rotate };
      if (error.resource === 'drawing complexity') session?.complexPages.set(page, geometry);
      else browserLimit = error;
    } finally { await task?.destroy(); }
  }
  signal.throwIfAborted();
  if (session && active !== session) throw new DOMException('PDF changed', 'AbortError');
  return paint(async (canvas, scale, clip) => {
    if (!knownNative && !serverHint && !browserLimit) {
      try { return await renderWithPDFium(id, stored, session?.file, page, geometry, canvas, scale, signal, clip); }
      catch (error) {
        if (!(error instanceof PDFRenderLimit)) throw error;
        browserLimit = error;
      }
    }
    signal.throwIfAborted();
    try {
      if (await renderNative(id, page, geometry, canvas, scale, signal, clip, session, report)) {
        session?.nativePages.set(page, { geometry });
        return;
      }
    } catch (error) {
      if (tiles && error instanceof NativeRetry) {
        // Do not repeat an expensive failed PDF.js or WASM render on each retry.
        session.nativePages.set(page, { geometry, browserLimit });
        session.nativeRetry = error;
      }
      throw error;
    }
    if (browserLimit) {
      session?.nativePages.delete(page);
      session?.limitedPages.set(page, browserLimit);
      throw browserLimit;
    }
    throw Error('High-resolution rendering is unavailable for this sheet.');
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
  try {
    const renderGroup = () => withPageRenderer(id, page, controller.signal,
      draw => renderTileGroup(draw, level.scale, group, controller.signal), { tiles: true, foreground, progress });
    for (;;) {
      try {
        await schedule(renderGroup, controller.signal, foreground);
        break;
      } catch (error) {
        if (!(error instanceof NativeRetry)) throw error;
        // Leave the serial renderer free for other sheets and search. Re-enter
        // through the visibility/priority queue with only the still-needed tiles.
        await error.wait(controller.signal);
      }
    }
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

export async function dimensionReferences(id, number, signal) {
  const {readDimensionReferences} = await import('./pdf-dimensions.mjs');
  return schedule(() => {
    const session = active;
    if (session?.id !== id || session.stored.native_pages?.includes(number) ||
      session.nativePages.has(number) || session.limitedPages.has(number) || session.complexPages.has(number)) return [];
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
