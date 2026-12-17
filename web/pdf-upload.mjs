const parallelParts = 3;
const sampleSize = 64 * 1024;
const mib = value => (value / 1024 ** 2).toFixed(1);
const uploadIDs = new Map();

async function sha256(value) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', value));
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

async function identity(file) {
  const head = file.slice(0, sampleSize);
  const tail = file.slice(-sampleSize);
  const sample = new Blob([JSON.stringify([file.name, file.size, file.lastModified]), head, tail]);
  return sha256(await sample.arrayBuffer());
}

export async function batchUploadId(file, target, actor) {
  const key = JSON.stringify([target, actor, await identity(file)]);
  return (await sha256(new TextEncoder().encode(key))).slice(0, 32);
}
export { batchUploadId as folderUploadId };

export function retryableUploadError(error) {
  if (error?.status) return [408, 425, 429].includes(error.status) ||
    (error.status >= 500 && error.status !== 507);
  return error instanceof TypeError || ['TimeoutError', 'NetworkError'].includes(error?.name);
}

export function waitForUploadRetry(ms, signal) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', abort, { once: true });
  });
}

function uploadSignal(signal, bytes = 0) {
  const timeout = AbortSignal.timeout(60_000 + Math.ceil(bytes / 65536) * 1000);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function savedUploadID(key) {
  try { return uploadIDs.get(key) ?? sessionStorage.getItem(key); }
  catch { return uploadIDs.get(key); }
}

function saveUploadID(key, id) {
  if (id) uploadIDs.set(key, id);
  else uploadIDs.delete(key);
  try {
    if (id) sessionStorage.setItem(key, id);
    else sessionStorage.removeItem(key);
  } catch { /* Third-party storage can be disabled in the ERP tab. */ }
}

async function retry(request, signal) {
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    try { return await request(); }
    catch (error) {
      signal?.throwIfAborted();
      if (attempt === 3 || !retryableUploadError(error)) throw error;
      await waitForUploadRetry(500 * 2 ** attempt, signal);
    }
  }
}

export async function uploadPDF({ api, file, query, pages, actor, progress, singleLimit, signal }) {
  signal?.throwIfAborted();
  if (file.size <= singleLimit) {
    progress(`Uploading ${mib(file.size)} MiB…`);
    return api('/upload?' + query, { method: 'POST', body: file, signal: uploadSignal(signal, file.size),
      headers: { 'X-MGL-PDF-Pages': String(pages) } });
  }
  const fileKey = await identity(file);
  const key = `mgl-upload:${actor}:${await sha256(new TextEncoder().encode(`${query}:${fileKey}`))}`;
  const newID = () => crypto.randomUUID().replaceAll('-', '');
  let uploadId = savedUploadID(key) || query.get('entry') || newID();
  const start = () => retry(() => api('/pdf-uploads?' + query, {
    method: 'POST', body: { id: uploadId, pages, bytes: file.size, fileKey }, signal: uploadSignal(signal)
  }), signal);
  saveUploadID(key, uploadId);
  let state;
  try { state = await start(); }
  catch (error) {
    if (error.status !== 410) throw error;
    uploadId = newID();
    saveUploadID(key, uploadId);
    state = await start();
  }
  if (state.completed) {
    saveUploadID(key);
    return state.completed;
  }

  const count = Math.ceil(file.size / state.partSize);
  const known = new Set(state.uploadedParts);
  const parts = Array.from({ length: count }, (_, index) => index + 1).filter(number => !known.has(number));
  const chunk = number => file.slice((number - 1) * state.partSize, number * state.partSize);
  let uploaded = state.uploadedParts.reduce((total, number) => total + chunk(number).size, 0);
  const update = () => progress(`Uploading ${mib(uploaded)} / ${mib(file.size)} MiB · ${Math.floor(uploaded / file.size * 100)}%`);
  update();
  let failed;
  async function sendParts() {
    while (parts.length && !failed) {
      const number = parts.shift();
      const part = chunk(number);
      try {
        await retry(() => api(`/pdf-uploads/${uploadId}/parts/${number}`, { method: 'PUT', body: part,
          signal: uploadSignal(signal, part.size) }), signal);
        uploaded += part.size;
        update();
      } catch (error) { failed ??= error; }
    }
  }
  const concurrency = navigator.connection?.saveData ? 1 : parallelParts;
  await Promise.all(Array.from({ length: concurrency }, sendParts));
  if (failed) {
    if (failed.status === 409) {
      const current = await start();
      if (current.completed) {
        saveUploadID(key);
        return current.completed;
      }
    }
    throw failed;
  }
  progress('Verifying the PDF upload…');
  const drawing = await retry(() => api(`/pdf-uploads/${uploadId}/complete`, {
    method: 'POST', signal: uploadSignal(signal)
  }), signal);
  saveUploadID(key);
  return drawing;
}
