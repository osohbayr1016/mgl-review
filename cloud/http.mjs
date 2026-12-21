export class HttpError extends Error {
  constructor(status, message, headers) {
    super(message);
    this.status = status;
    this.headers = headers;
  }
}

export function require(condition, status, message) {
  if (!condition) throw new HttpError(status, message);
}

export const idPattern = /^[a-f0-9]{32}$/;
export const newId = () => crypto.randomUUID().replaceAll('-', '');
export const now = () => new Date().toISOString();
export const unixNow = () => Math.floor(Date.now() / 1000);

export function hex(bytes) {
  return Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
}

export async function digest(value) {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value;
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
}

export async function readBytes(request, max, requireLength = false) {
  const header = request.headers.get('Content-Length');
  require(header !== null || !requireLength, 411, 'Content length required');
  require(header === null || /^\d+$/.test(header), 400, 'Invalid content length');
  require(header === null || Number(header) <= max, 413, 'Upload is too large');
  require(request.body, 400, 'Request body required');
  const reader = request.body.getReader();
  const target = header === null ? null : new Uint8Array(Number(header));
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      require(size + value.length <= max, 413, 'Request is too large');
      require(!target || size + value.length <= target.length, 400, 'Invalid content length');
      if (target) target.set(value, size);
      else chunks.push(value);
      size += value.length;
    }
    require(size > 0 && (!target || size === target.length), 400, 'Incomplete request body');
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  if (target) return target;
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

export async function readJson(request, limit = 128 * 1024) {
  require(request.headers.get('Content-Type')?.split(';')[0] === 'application/json', 415, 'JSON required');
  const bytes = await readBytes(request, limit);
  let data;
  try { data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw new HttpError(400, 'Invalid JSON'); }
  require(data && typeof data === 'object' && !Array.isArray(data), 400, 'Expected a JSON object');
  return data;
}

export function nonempty(value, limit, label) {
  require(typeof value === 'string' && value.trim().length > 0 && value.length <= limit, 400, `Invalid ${label}`);
  return value.trim();
}

export function secure(response, tls, immutable = false, frameOrigin = null) {
  const headers = new Headers(response.headers);
  // Authorized, never-changing files (prepared sheet images) may stay in the
  // member's own browser cache. Shared caches must still not keep them.
  const privateImmutable = response.ok && headers.get('X-Review-Private-Immutable') === '1';
  headers.delete('X-Review-Private-Immutable');
  headers.set('Cache-Control', immutable ? 'public, max-age=31536000, immutable' :
    privateImmutable ? 'private, max-age=31536000, immutable' : 'private, no-store');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'no-referrer');
  if (frameOrigin || immutable) headers.set('Cross-Origin-Embedder-Policy', 'credentialless');
  if (frameOrigin) {
    headers.delete('X-Frame-Options');
    headers.set('Cross-Origin-Resource-Policy', 'cross-origin');
  } else headers.set('X-Frame-Options', 'DENY');
  headers.set('X-Robots-Tag', 'noindex, nofollow');
  headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  const bridge = frameOrigin ? '' : ' http://127.0.0.1:47821/mgl-review/ http://127.0.0.1:47824/mgl-review/ http://127.0.0.1:47827/mgl-review/';
  headers.set('Content-Security-Policy', `default-src 'self'; connect-src 'self'${bridge}; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob:; font-src 'self' blob:; object-src 'none'; frame-ancestors ${frameOrigin ?? "'none'"}; base-uri 'none'; form-action 'self'`);
  if (tls) headers.set('Strict-Transport-Security', 'max-age=31536000');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
