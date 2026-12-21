// Identify a prepared sheet image and its pixel size from its header bytes.
// Shared by the browser (before upload) and the Worker (before storing), so
// both accept exactly the same images: PNG, or lossless WebP (VP8L).
// Chromium wraps lossless WebP in an extended VP8X container with a colour
// profile, so walk the RIFF chunks instead of reading a fixed offset.

const fourcc = (bytes, offset) => String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
const metadataChunks = new Set(['VP8X', 'ICCP', 'EXIF', 'XMP ']);

function webpSize(bytes, view) {
  if (bytes.length < 20 || fourcc(bytes, 0) !== 'RIFF' || fourcc(bytes, 8) !== 'WEBP' ||
      view.getUint32(4, true) + 8 !== bytes.length) return null;
  let size = null, canvas = null;
  for (let offset = 12; offset < bytes.length;) {
    if (offset + 8 > bytes.length) return null;
    const type = fourcc(bytes, offset), length = view.getUint32(offset + 4, true), data = offset + 8;
    if (data + length > bytes.length) return null;
    if (type === 'VP8L') {
      // One lossless image: signature byte, then 14-bit width-1 and height-1.
      if (size || length < 5 || bytes[data] !== 0x2f) return null;
      const bits = view.getUint32(data + 1, true);
      size = [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1];
    } else if (type === 'VP8X') {
      if (length < 10) return null;
      const read24 = at => bytes[at] | bytes[at + 1] << 8 | bytes[at + 2] << 16;
      canvas = [read24(data + 4) + 1, read24(data + 7) + 1];
    } else if (!metadataChunks.has(type)) return null; // Lossy, alpha or animation.
    offset = data + length + (length & 1);
  }
  if (!size || (canvas && (canvas[0] !== size[0] || canvas[1] !== size[1]))) return null;
  return { format: 'webp', size };
}

export function imageFormat(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  if (bytes.length >= 33 && view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a &&
      view.getUint32(8) === 13 && view.getUint32(12) === 0x49484452) {
    return { format: 'png', size: [view.getUint32(16), view.getUint32(20)] };
  }
  return webpSize(bytes, view);
}
