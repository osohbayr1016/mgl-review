import { init } from './pdfium.mjs';

const rangeSize = 1024 ** 2;
const rangeBudget = 128 * rangeSize;
const cachedRanges = 8;
const maxRegionSide = 2048;
const renderFlags = 0x01 | 0x10 | 0x200; // Annotations, RGBA byte order, limited image cache.

let engine, documentHandle, pageHandle, pageNumber, readError;

function rangeReader({ url, size, file }) {
  const reader = file && new FileReaderSync();
  const cache = new Map();
  let read = 0;
  return offset => {
    const begin = Math.floor(offset / rangeSize) * rangeSize;
    const cached = cache.get(begin);
    if (cached) {
      cache.delete(begin);
      cache.set(begin, cached);
      return cached;
    }
    const end = Math.min(size, begin + rangeSize);
    read += end - begin;
    if (read > rangeBudget) throw new RangeError('PDF data');
    let buffer;
    if (reader) buffer = reader.readAsArrayBuffer(file.slice(begin, end));
    else {
      const request = new XMLHttpRequest();
      // PDFium reads synchronously through its native file callback. This
      // request blocks only the disposable renderer worker.
      request.open('GET', url, false);
      request.responseType = 'arraybuffer';
      request.setRequestHeader('Range', `bytes=${begin}-${end - 1}`);
      request.send();
      if (request.status === 401 || request.status === 403) throw Error('Sign in again to read this PDF');
      if (request.status !== 206 ||
          request.getResponseHeader('Content-Range') !== `bytes ${begin}-${end - 1}/${size}`) {
        throw Error('Could not read this PDF range');
      }
      buffer = request.response;
    }
    if (buffer?.byteLength !== end - begin) throw Error('Incomplete PDF range');
    const chunk = new Uint8Array(buffer);
    if (cache.size === cachedRanges) cache.delete(cache.keys().next().value);
    cache.set(begin, chunk);
    return chunk;
  };
}

async function open(source) {
  engine = await init({ locateFile: () => new URL('./pdfium.wasm', import.meta.url).href });
  engine.PDFiumExt_Init();
  const { pdfium } = engine;
  const read = rangeReader(source);
  const readBlock = pdfium.addFunction((_param, position, pointer, size) => {
    const end = position + size;
    if (readError || position < 0 || size < 0 || end > source.size) return 0;
    try {
      for (let offset = position; offset < end;) {
        const chunk = read(offset);
        const begin = offset % rangeSize;
        const length = Math.min(end - offset, chunk.length - begin);
        pdfium.HEAPU8.set(chunk.subarray(begin, begin + length), pointer + offset - position);
        offset += length;
      }
      return 1;
    } catch (error) {
      readError = error;
      return 0;
    }
  }, 'iiiii');
  // wasm32 FPDF_FILEACCESS: file length, GetBlock callback, user data.
  const access = pdfium.wasmExports.malloc(12);
  if (!access) throw new RangeError('PDFium memory allocation failed');
  pdfium.HEAPU32.set([source.size, readBlock, 0], access / 4);
  documentHandle = engine.FPDF_LoadCustomDocument(access, null);
  if (readError) throw readError;
  if (!documentHandle || engine.FPDF_GetPageCount(documentHandle) !== source.pages) {
    throw Error('PDFium could not open this drawing revision');
  }
}

function render({ page, geometry, scale, clip }) {
  if (pageNumber !== page) {
    if (pageHandle) engine.FPDF_ClosePage(pageHandle);
    pageHandle = engine.FPDF_LoadPage(documentHandle, page - 1);
    if (readError) throw readError;
    if (!pageHandle) throw Error('PDFium could not read this sheet');
    pageNumber = page;
  }
  const { width, height, offset: [left, top] } = clip;
  if (![width, height].every(value => Number.isInteger(value) && value > 0 && value <= maxRegionSide)) {
    throw new RangeError('PDFium tile allocation exceeded');
  }
  const { pdfium } = engine;
  const matrix = pdfium.wasmExports.malloc(40);
  if (!matrix) throw new RangeError('PDFium memory allocation failed');
  let bitmap;
  try {
    // Viewer tiles send only the stored sheet size; the scale check below
    // still rejects a sheet whose proportions differ from the review geometry.
    if (geometry.view) {
      if (!engine.FPDF_GetPageBoundingBox(pageHandle, matrix) ||
          engine.FPDFPage_GetRotation(pageHandle) * 90 !== geometry.rotation) {
        throw Error('PDFium sheet geometry does not match the review coordinates');
      }
      const [xMin, yMax, xMax, yMin] = pdfium.HEAPF32.subarray(matrix / 4, matrix / 4 + 4);
      if (![xMin, yMin, xMax, yMax].every((value, index) => Math.abs(value - geometry.view[index]) < 0.02)) {
        throw Error('PDFium sheet bounds do not match the review coordinates');
      }
    }
    const xScale = geometry.width * scale / engine.FPDF_GetPageWidthF(pageHandle);
    const yScale = geometry.height * scale / engine.FPDF_GetPageHeightF(pageHandle);
    if (![xScale, yScale].every(value => Number.isFinite(value) && value > 0) ||
        Math.abs(xScale - yScale) > 0.001 * Math.max(xScale, yScale)) {
      throw Error('PDFium sheet dimensions do not match the review coordinates');
    }
    // PDFium already applies the crop and intrinsic page rotation. Add the
    // requested scale and the tile's offset in the same pixel space as PDF.js.
    pdfium.HEAPF32.set([xScale, 0, 0, yScale, -left, -top, 0, 0, width, height], matrix / 4);
    bitmap = engine.FPDFBitmap_Create(width, height, 1);
    if (!bitmap) throw new RangeError('PDFium memory allocation failed');
    engine.FPDFBitmap_FillRect(bitmap, 0, 0, width, height, 0xFFFFFFFF);
    engine.FPDF_RenderPageBitmapWithMatrix(bitmap, pageHandle, matrix, matrix + 24, renderFlags);
    if (readError) throw readError;
    const pointer = engine.FPDFBitmap_GetBuffer(bitmap);
    const stride = engine.FPDFBitmap_GetStride(bitmap);
    if (!pointer || stride !== width * 4) throw Error('Invalid PDFium tile');
    return pdfium.HEAPU8.slice(pointer, pointer + stride * height).buffer;
  } finally {
    if (bitmap) engine.FPDFBitmap_Destroy(bitmap);
    pdfium.wasmExports.free(matrix);
  }
}

self.onmessage = async ({ data }) => {
  try {
    if (!documentHandle) await open(data.source);
    const pixels = render(data);
    self.postMessage({ pixels }, [pixels]);
  } catch (error) {
    const resource = error instanceof RangeError
      ? (error.message === 'PDF data' ? 'PDF data' : 'PDFium memory') : null;
    self.postMessage({ error: error.message, resource });
  }
};
