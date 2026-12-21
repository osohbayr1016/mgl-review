export const rasterCanvasBytes = 32 * 1024 ** 2;
export const maxRasterSide = 8192;
export const maxDecodedStreamBytes = 128 * 1024 ** 2;
const maxSourcePixels = 48 * 1024 ** 2;
const maxPageRasterBytes = 96 * 1024 ** 2;
const maxScratchBytes = 128 * 1024 ** 2;
const maxSheetOperations = 750000;
const sheetUse = new WeakMap();

export class PDFRenderLimit extends Error {
  name = 'PDFRenderLimit';

  constructor(resource) {
    super(`This sheet exceeds the browser's ${resource} limit. Download the original PDF for full detail.`);
    this.resource = resource;
  }
}

export function enforceWorkerLimit(resource) {
  const error = new PDFRenderLimit(resource);
  // PDF.js can recover from some image errors by leaving the image blank.
  // Notify the caller so it rejects the sheet instead of accepting incomplete drawing content.
  self.postMessage({ reviewPDFLimit: resource });
  throw error;
}

export function checkImageDimensions(width, height) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 ||
      width * height > maxSourcePixels) enforceWorkerLimit('source image size');
}

function usage(sheet) {
  let use = sheetUse.get(sheet);
  if (!use) {
    use = { operations: 0, rasterBytes: 0 };
    sheetUse.set(sheet, use);
  }
  return use;
}

export function countSheetImage(sheet, width, height) {
  const use = usage(sheet);
  use.rasterBytes += width * height * 4;
  if (use.rasterBytes > maxPageRasterBytes) enforceWorkerLimit('decoded image memory');
}

export function countSheetOperation(sheet) {
  if (++usage(sheet).operations > maxSheetOperations) enforceWorkerLimit('drawing complexity');
}

export function workerCanvas(width, height) {
  if (width * height * 4 > rasterCanvasBytes * 2) enforceWorkerLimit('temporary canvas memory');
  return new OffscreenCanvas(width, height);
}

// Average a source block straight into the smaller RGB buffer. This avoids
// first expanding an entire grayscale scan into a full-resolution RGB surface.
export function reduceScan(data, width, height, components) {
  const factor = Math.ceil(Math.max(width / maxRasterSide, height / maxRasterSide,
    Math.sqrt(width * height * 4 / rasterCanvasBytes)));
  const scaledWidth = Math.ceil(width / factor);
  const scaledHeight = Math.ceil(height / factor);
  const pixels = new Uint8Array(scaledWidth * scaledHeight * 3);
  let target = 0;
  for (let y = 0; y < height; y += factor) {
    const bottom = Math.min(y + factor, height);
    for (let x = 0; x < width; x += factor) {
      const right = Math.min(x + factor, width);
      let red = 0, green = 0, blue = 0;
      for (let row = y; row < bottom; row++) {
        let offset = (row * width + x) * components;
        for (let column = x; column < right; column++, offset += components) {
          red += data[offset];
          if (components === 3) {
            green += data[offset + 1];
            blue += data[offset + 2];
          }
        }
      }
      const count = (right - x) * (bottom - y);
      pixels[target++] = Math.round(red / count);
      pixels[target++] = Math.round((components === 1 ? red : green) / count);
      pixels[target++] = Math.round((components === 1 ? red : blue) / count);
    }
  }
  return { width: scaledWidth, height: scaledHeight, pixels };
}

// PDF.js also allocates intermediate canvases when painting masks, images and transparency groups.
export class SoftwareCanvasFactory {
  #sizes = new WeakMap();
  #allocated = 0;

  constructor({ ownerDocument }) {
    this.ownerDocument = ownerDocument;
  }

  create(width, height) {
    const canvas = this.ownerDocument.createElement('canvas');
    const entry = { canvas, context: null };
    this.reset(entry, width, height);
    entry.context = canvas.getContext('2d', { willReadFrequently: true });
    return entry;
  }

  reset(entry, width, height) {
    const bytes = Math.ceil(width) * Math.ceil(height) * 4;
    const total = this.#allocated - (this.#sizes.get(entry) ?? 0) + bytes;
    if (width < 1 || height < 1 || !Number.isSafeInteger(bytes) ||
      bytes > rasterCanvasBytes * 2 || total > maxScratchBytes) throw new PDFRenderLimit('temporary canvas memory');
    this.#allocated = total;
    this.#sizes.set(entry, bytes);
    entry.canvas.width = width;
    entry.canvas.height = height;
  }

  // PDF.js 6.5+ asks the factory for the opaque page context it paints into.
  getNoAlphaContext(canvas) {
    return canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  }

  destroy(entry) {
    this.#allocated -= this.#sizes.get(entry) ?? 0;
    this.#sizes.delete(entry);
    entry.canvas.width = entry.canvas.height = 0;
    entry.canvas = entry.context = null;
  }
}
