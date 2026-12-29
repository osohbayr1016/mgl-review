import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { build, transform } from 'esbuild';
import { buildPDFium } from './build-pdfium.mjs';

const location = relative => fileURLToPath(new URL(relative, import.meta.url));
const vendor = 'node_modules/pdfjs-dist';
const pdfVersion = createHash('sha256')
  .update(await readFile(import.meta.filename))
  .update(await readFile(location('package-lock.json')))
  .update(await readFile(location('pdf-range-bytes.mjs')))
  .update(await readFile(location('../web/pdf-render-limits.mjs')))
  .digest('hex').slice(0, 20);
const pdfDirectory = `dist/static/pdfjs/${pdfVersion}`;
await mkdir(location(pdfDirectory), { recursive: true });
await cp(location('../web/favicon.ico'), location('dist/favicon.ico'));
for (const file of ['mgl-review.svg', 'plan.svg', 'apple-touch-icon.png', 'review-preview.png']) {
  await cp(location(`../web/${file}`), location(`dist/static/${file}`));
}
const page = await readFile(location('../web/workspace.html'), 'utf8');
await writeFile(location('dist/index.html'), page
  .replace('<html lang="en">', '<html lang="en" data-renderer="browser">'));
for (const file of ['workspace.js', 'workspace.css', 'catalog-actions.mjs', 'assignee-search.mjs', 'geometry.mjs', 'live.mjs', 'sketch.mjs', 'reactions.mjs', 'emoji-glyphs.mjs', 'emoji.json', 'emoji.LICENSE.txt',
  'reaction-emoji.LICENSE.txt', ...Array.from({length:16},(_,i)=>'reaction-emoji-'+i+'.webp'), 'pdf-upload.mjs',
  'markup-model.mjs', 'markup-geometry.mjs', 'markup-svg.mjs', 'markup-controls.mjs', 'polygon-clip.mjs',
  'chatgpt-review.mjs', 'chatgpt-worker.mjs', 'sheet-reviews.mjs',
  'approval-queue.mjs', 'approval-queue.css',
  'layer-model.mjs', 'layer-panel.mjs', 'layer-output.mjs', 'pdf-cache.mjs', 'sheet-names.mjs', 'sheet-publish.mjs', 'image-format.mjs']) {
  await cp(location(`../web/${file}`), location(`dist/static/${file}`));
}
await build({ stdin:{contents:"export { PDFDocument, PDFName, PDFHexString, PDFArray, PDFDict, PDFOperator, degrees } from 'pdf-lib';",
  resolveDir:location('.')}, outfile:location('dist/static/pdf-writer.mjs'), bundle:true, format:'esm',
  platform:'browser', target:'es2023', minify:true, legalComments:'inline' });
await cp(location('node_modules/pdf-lib/LICENSE.md'),location('dist/static/pdf-writer.LICENSE.txt'));
const renderer = await readFile(location('../web/browser-pdf.mjs'), 'utf8');
await writeFile(location('dist/static/browser-pdf.mjs'), renderer
  .replaceAll('./pdfjs/', `./pdfjs/${pdfVersion}/`)
  .replace('./pdfium-worker.mjs', await buildPDFium()));
await cp(location('pdf-range-bytes.mjs'), location(`${pdfDirectory}/range-bytes.mjs`));
await cp(location('../web/pdf-render-limits.mjs'), location(`${pdfDirectory}/render-limits.mjs`));
for (const file of ['LICENSE', 'cmaps', 'standard_fonts', 'iccs', 'wasm']) {
  await cp(location(`${vendor}/${file}`), location(`${pdfDirectory}/${file}`), { recursive: true });
}

function replacePDFJS(source, original, replacement) {
  if (source.split(original).length !== 2) throw Error(`Review PDF.js integration: ${original}`);
  return source.replace(original, replacement);
}

// Keep the unmodified ingest checks. For an already indexed remote revision,
// defer the PDF.js tail-page walk if its stored count agrees with the catalog.
// PDF.js otherwise reads every first-level page dictionary at startup.
let pdfAPI = replacePDFJS(await readFile(location(`${vendor}/build/pdf.mjs`), 'utf8'),
  '    evaluatorOptions: {\n      maxImageSize,',
  '    evaluatorOptions: {\n      mglReviewPageCount: Number.isSafeInteger(src.mglReviewPageCount) ? src.mglReviewPageCount : 0,\n      maxImageSize,');
// Each slice reports the drawing operations already painted. While the worker
// is still parsing, its decoded content cursor bounds the completed fraction.
pdfAPI = replacePDFJS(pdfAPI, '    intentState.operatorList.lastChunk = operatorListChunk.lastChunk;',
  `    intentState.operatorList.lastChunk = operatorListChunk.lastChunk;
    intentState.operatorList.reviewParsed = operatorListChunk.reviewParsed;`);
pdfAPI = replacePDFJS(pdfAPI, '    if (this.operatorListIdx === operatorList.argsArray.length) {',
  `    if (this.task.onReviewProgress && this.operatorListIdx > 0) {
      const parsed = operatorList.lastChunk ? 1 : operatorList.reviewParsed;
      if (parsed > 0) this.task.onReviewProgress(parsed * this.operatorListIdx / operatorList.argsArray.length);
    }
    if (this.operatorListIdx === operatorList.argsArray.length) {`);
// Scope appearance changes to actual paint calls. Saving the context at BDC
// would also undo PDF graphics-state changes intended to survive EMC.
pdfAPI = replacePDFJS(pdfAPI, 'visible: this.optionalContentConfig.isVisible(properties)',
  'visible: this.optionalContentConfig.isVisible(properties), review: this.optionalContentConfig.reviewStyles?.get(properties?.id)');
const paintStart = pdfAPI.indexOf('  stroke(opIdx, path, consumePath = true)');
const paintEnd = pdfAPI.indexOf('  isContentVisible() {',paintStart);
if (paintStart < 0 || paintEnd < 0) throw Error('Review PDF.js layer paint integration');
const paints = pdfAPI.slice(paintStart,paintEnd)
  .replace(/^([ \t]*)((?:this\.)?ctx)\.(fill|stroke|fillText|strokeText|fillRect|drawImage)\((.+)\);$/gm,
    '$1if (this.optionalContentConfig?.reviewStyles) this.reviewPaint($2, "$3", $4); else $2.$3($4);')
  .replace(/^([ \t]*)drawImageAtIntegerCoords\(ctx, (.+)\);$/gm,
    '$1if (this.optionalContentConfig?.reviewStyles) this.reviewPaint(ctx, "image", $2); else drawImageAtIntegerCoords(ctx, $2);');
pdfAPI = pdfAPI.slice(0,paintStart) + paints + `
  reviewPaint(ctx, method, ...args) {
    const styles = this.optionalContentConfig?.reviewStyles;
    const style = styles && this.markedContentStack.findLast(entry => entry.review)?.review;
    if (style) {
      ctx.save();
      ctx.globalAlpha *= style.opacity;
      if (style.color) ctx.fillStyle = ctx.strokeStyle = style.color;
    }
    if (method === "image") drawImageAtIntegerCoords(ctx,...args);
    else ctx[method](...args);
    if (style) ctx.restore();
  }
` + pdfAPI.slice(paintEnd);
let pdfWorker = await readFile(location(`${vendor}/build/pdf.worker.mjs`), 'utf8');
// Only inspect byte ranges that the decoder already knows. Reading "length"
// on an arbitrary DecodeStream can force a decode or throw.
pdfWorker = replacePDFJS(pdfWorker, '      const opList = new OperatorList(intent, sink);',
  `      const opList = new OperatorList(intent, sink);
      const contents = contentStream instanceof StreamsSequenceStream ? contentStream.streams : [contentStream];
      if (contents.every(part => part instanceof Stream)) {
        const size = contents.reduce((sum, part) => sum + part.end - part.start, 0);
        const start = contentStream.start ?? 0;
        if (size > 0) opList.reviewPosition = () => (contentStream.pos - start) / size;
      }`);
pdfWorker = replacePDFJS(pdfWorker, '    this._streamSink.enqueue({\n      fnArray: this.fnArray,',
  `    const position = this.reviewPosition?.();
    this._streamSink.enqueue({
      reviewParsed: position > 0 && position < 1 ? position : 0,
      fnArray: this.fnArray,`);
const streamStart = pdfWorker.indexOf('class ChunkedStream extends Stream {');
const streamEnd = pdfWorker.indexOf('class ChunkedStreamManager {', streamStart);
if (streamStart < 0 || streamEnd < 0) throw Error('PDF.js range stream integration needs to be reviewed for this version');
let rangeStream = pdfWorker.slice(streamStart, streamEnd);
rangeStream = replacePDFJS(rangeStream, '    super(new Uint8Array(length), 0, length, null);',
  `    super(new Uint8Array(0), 0, length, null);
    this.rangeBytes = new PDFRangeBytes(length, chunkSize);
    Object.defineProperty(this, "bytes", { get: () => this.rangeBytes.subarray(0, length) });`);
rangeStream = replacePDFJS(rangeStream, 'end !== this.bytes.length', 'end !== this.rangeBytes.length');
rangeStream = replacePDFJS(rangeStream, 'this.bytes.set(new Uint8Array(chunk), begin);', 'this.rangeBytes.set(new Uint8Array(chunk), begin);');
rangeStream = replacePDFJS(rangeStream, 'this.bytes.set(new Uint8Array(data), position);', 'this.rangeBytes.set(new Uint8Array(data), position);');
rangeStream = replacePDFJS(rangeStream, 'return this.bytes[this.pos++];', 'return this.rangeBytes.at(this.pos++);');
rangeStream = replacePDFJS(rangeStream, 'return this.bytes.subarray(pos, endPos);', 'return this.rangeBytes.subarray(pos, endPos);');
rangeStream = replacePDFJS(rangeStream, 'return this.bytes.subarray(begin, end);', 'return this.rangeBytes.subarray(begin, end);');
rangeStream = replacePDFJS(rangeStream, '  getBaseStreams() {',
  `  clone() {
    return this.makeSubStream(this.start, this.length, this.dict?.clone());
  }
  getBaseStreams() {`);
pdfWorker = `import { PDFRangeBytes } from "./range-bytes.mjs";
import { checkImageDimensions, countSheetImage, countSheetOperation, enforceWorkerLimit,
  maxDecodedStreamBytes, maxRasterSide, reduceScan, workerCanvas } from "./render-limits.mjs";\n` +
  pdfWorker.slice(0, streamStart) + rangeStream + pdfWorker.slice(streamEnd);
pdfWorker = replacePDFJS(pdfWorker, 'length: stream.bytes.byteLength', 'length: stream.length');
pdfWorker = replacePDFJS(pdfWorker,
  'new Uint8Array(stream.bytes.buffer, stream.start, stream.end - stream.start)',
  'stream.getByteRange(stream.start, stream.end)');
pdfWorker = replacePDFJS(pdfWorker,
  'if (currentNode === this.toplevelPagesDict && lastKid instanceof Ref && !pageDictCache.has(lastKid))',
  'if (!this.pdfManager.evaluatorOptions.mglReviewPageCount && currentNode === this.toplevelPagesDict && lastKid instanceof Ref && !pageDictCache.has(lastKid))');
pdfWorker = replacePDFJS(pdfWorker,
  '    await this.ensureDoc("checkLastPage", [recoveryMode]);',
  '    const expected = this.evaluatorOptions.mglReviewPageCount;\n    if (recoveryMode || !expected || expected !== await this.ensureCatalog("numPages")) {\n      await this.ensureDoc("checkLastPage", [recoveryMode]);\n    }');
// The default PDF.js canvas probe can request gigabyte-sized canvases.
pdfWorker = replacePDFJS(pdfWorker,
  'return shadow(this, "MAX_DIM", this._guessMax(MIN_IMAGE_DIM, MAX_IMAGE_DIM, 0, 1));',
  'return maxRasterSide;');
if (pdfWorker.split('new OffscreenCanvas(').length !== 11 || pdfWorker.split('.getContext("2d")').length !== 8) {
  throw Error('Review PDF.js software canvas allocation points');
}
pdfWorker = pdfWorker.replaceAll('new OffscreenCanvas(', 'workerCanvas(')
  .replaceAll('.getContext("2d")', '.getContext("2d", { willReadFrequently: true })');
pdfWorker = replacePDFJS(pdfWorker, '  ensureBuffer(requested) {\n    const buffer = this.buffer;',
  `  ensureBuffer(requested) {
    if (requested > maxDecodedStreamBytes) enforceWorkerLimit("decoded stream size");
    const buffer = this.buffer;`);
pdfWorker = replacePDFJS(pdfWorker, '    const buffer2 = new Uint8Array(size);',
  '    const buffer2 = new Uint8Array(Math.min(size, maxDecodedStreamBytes));');
pdfWorker = replacePDFJS(pdfWorker, '    this.width = width;\n    this.height = height;\n    this.interpolate = dict.get("I", "Interpolate");',
  '    checkImageDimensions(width, height);\n    this.width = width;\n    this.height = height;\n    this.interpolate = dict.get("I", "Interpolate");');
pdfWorker = replacePDFJS(pdfWorker, '  async createImageData(forceRGBA = false, isOffscreenCanvasSupported = false) {\n    const drawWidth = this.drawWidth;\n    const drawHeight = this.drawHeight;',
  `  async createImageData(forceRGBA = false, isOffscreenCanvasSupported = false) {
    const drawWidth = this.drawWidth;
    const drawHeight = this.drawHeight;
    checkImageDimensions(drawWidth, drawHeight);`);
pdfWorker = replacePDFJS(pdfWorker, '      const reducePower = ImageResizer.getReducePower(frameWidth, frameHeight);',
  '      checkImageDimensions(frameWidth, frameHeight);\n      const reducePower = ImageResizer.getReducePower(frameWidth, frameHeight);');
pdfWorker = replacePDFJS(pdfWorker,
  '    const mustBeResized = isOffscreenCanvasSupported && ImageResizer.needsToBeResized(drawWidth, drawHeight);',
  `    const mustBeResized = isOffscreenCanvasSupported && ImageResizer.needsToBeResized(drawWidth, drawHeight);
    if (mustBeResized && !forceRGBA && !this.smask && !this.mask && !this.needsDecode && bpc === 8 &&
        drawWidth === originalWidth && drawHeight === originalHeight &&
        !(this.image instanceof JpegStream) && !this.jpxDecoderOptions &&
        (this.colorSpace.name === "DeviceGray" || this.colorSpace.name === "DeviceRGB")) {
      const samples = await this.getImageBytes(originalHeight * rowBytes, { internal: true });
      if (samples.length === drawWidth * drawHeight * numComps) {
        const scan = reduceScan(samples, drawWidth, drawHeight, numComps);
        return this.createBitmap(ImageKind.RGB_24BPP, scan.width, scan.height, scan.pixels);
      }
    }`);
pdfWorker = replacePDFJS(pdfWorker, 'function prepareComponents(frame) {',
  'function prepareComponents(frame) {\n  checkImageDimensions(frame.samplesPerLine, frame.scanLines);');
pdfWorker = replacePDFJS(pdfWorker, '    if (maxImageSize !== -1 && w * h > maxImageSize) {',
  '    checkImageDimensions(w, h);\n    if (maxImageSize !== -1 && w * h > maxImageSize) {');
pdfWorker = replacePDFJS(pdfWorker, '  static MIN_IMAGES_TO_CACHE = 10;\n  static MAX_BYTE_SIZE = 5e7;',
  '  static MIN_IMAGES_TO_CACHE = 0;\n  static MAX_BYTE_SIZE = 16 * 1024 ** 2;');
pdfWorker = replacePDFJS(pdfWorker, '    PDFImage.buildImage({\n      xref: this.xref,',
  '    await PDFImage.buildImage({\n      xref: this.xref,');
pdfWorker = replacePDFJS(pdfWorker, '      imgData = await imageObj.createImageData(false, isOffscreenCanvasSupported);',
  '      imgData = await imageObj.createImageData(false, isOffscreenCanvasSupported);\n      countSheetImage(operatorList, imgData.width, imgData.height);');
pdfWorker = replacePDFJS(pdfWorker, '        imgData = await imageObj.createImageData(true, false);',
  '        imgData = await imageObj.createImageData(true, false);\n        countSheetImage(operatorList, imgData.width, imgData.height);');
pdfWorker = replacePDFJS(pdfWorker, '      const objId = `mask_${this.idFactory.createObjId()}`;',
  '      countSheetImage(operatorList, imgData.width, imgData.height);\n      const objId = `mask_${this.idFactory.createObjId()}`;');
pdfWorker = replacePDFJS(pdfWorker, '  addOp(fn, args) {\n    this.optimizer.push(fn, args);',
  '  addOp(fn, args) {\n    countSheetOperation(this);\n    this.optimizer.push(fn, args);');
for (const [name, source] of [['pdf.min.mjs', pdfAPI], ['pdf.worker.min.mjs', pdfWorker]]) {
  const compiled = await transform(source, { format: 'esm', target: 'es2023', minify: true, legalComments: 'inline',
    banner: '/* Mozilla PDF.js. MGL Review adds sparse ranges, lazy validation and bounded software rendering. */' });
  await writeFile(location(`${pdfDirectory}/${name}`), compiled.code);
}
await build({ entryPoints: [location('worker.mjs')], outfile: location('dist/_worker.js'), bundle: true, format: 'esm', target: 'es2023' });
