// PDF.js indexes the original file by absolute offset. Store received ranges
// without reserving a typed array as large as the file.
export class PDFRangeBytes {
  #chunks = new Map();

  constructor(length, chunkSize) {
    this.length = length;
    this.chunkSize = chunkSize;
  }

  set(data, begin) {
    const end = begin + data.length;
    if (begin < 0 || begin % this.chunkSize || end > this.length || (end % this.chunkSize && end !== this.length)) {
      throw new Error('Unaligned PDF data range');
    }
    const range = { data, begin, end };
    for (let offset = begin; offset < end; offset += this.chunkSize) {
      this.#chunks.set(offset / this.chunkSize, range);
    }
  }

  at(offset) {
    const range = this.#chunks.get(Math.floor(offset / this.chunkSize));
    return range.data[offset - range.begin];
  }

  subarray(begin, end) {
    if (end <= begin) return new Uint8Array(0);
    const first = this.#chunks.get(Math.floor(begin / this.chunkSize));
    if (end <= first.end) return first.data.subarray(begin - first.begin, end - first.begin);

    const output = new Uint8Array(end - begin);
    for (let offset = begin; offset < end;) {
      const range = this.#chunks.get(Math.floor(offset / this.chunkSize));
      const next = Math.min(end, range.end);
      output.set(range.data.subarray(offset - range.begin, next - range.begin), offset - begin);
      offset = next;
    }
    return output;
  }
}
