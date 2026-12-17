import { idPattern, readBytes, require } from './http.mjs';

const mib = 1024 ** 2;
const revisionLimit = 256 * mib;
const minimumPageBudget = 320 * 1024;
const fitLimit = 6 * mib;
const thumbnailLimit = 256 * 1024;
const retryDelay = 15000;

export const preparedPagesColumn = `(SELECT json_group_array(json_array(p.page,p.width,p.height,p.scale,p.sheet_number,p.sheet_title))
  FROM review_prepared_pages p WHERE p.revision=r.id) AS prepared_pages`;
export const preparationStateColumn = `(SELECT state FROM review_preview_jobs q WHERE q.revision=r.id) AS preparation_state`;

export async function retryPreparation(db, revision) {
  await db.prepare(`UPDATE review_preview_jobs SET state='queued', next_page=1, attempts=0, available_at=0, lease_until=0
    WHERE revision=? AND state='partial'`).bind(revision).run();
}

const imageKey = (revision, page, kind) => `revisions/${revision}/prepared-v1/${page}/${kind}.png`;

export async function preparedPage(bucket, row, pageText, filename, method) {
  const page = Number(pageText);
  require(/^[1-9]\d*$/.test(pageText) && Number.isInteger(page) && page <= row.pages, 404, 'Sheet not found');
  require(filename === 'fit.png' || filename === 'thumb.png', 404, 'Preview not found');
  const kind = filename.slice(0, -4);
  const key = imageKey(row.id, page, kind);
  const object = method === 'HEAD' ? await bucket.head(key) : await bucket.get(key);
  require(object, 404, 'Preview not ready');
  return new Response(object.body ?? null, { headers: {
    'Content-Type': 'image/png', 'Content-Length': String(object.size)
  } });
}

function pngSize(png) {
  if (png.length < 33) throw Error('Incomplete preview');
  const data = new DataView(png.buffer, png.byteOffset, png.length);
  if (data.getUint32(0) !== 0x89504e47 || data.getUint32(4) !== 0x0d0a1a0a ||
      data.getUint32(8) !== 13 || data.getUint32(12) !== 0x49484452) throw Error('Invalid preview');
  return [data.getUint32(16), data.getUint32(20)];
}

function sheetFields(name) {
  if (name === undefined) return [null,null]; // Older container or reduced retry.
  if (!name || typeof name.number !== 'string' || !/^[A-ZА-ЯЁӨҮ0-9.-]{1,24}$/u.test(name.number) ||
      typeof name.title !== 'string' || name.title.length > 360 || /[\p{Cc}\p{Cf}]/u.test(name.title)) return ['', ''];
  return [name.number, name.title];
}

export async function readPreparedPage(response) {
  const [width, height, scale, name] = JSON.parse(response.headers.get('X-Review-Geometry') ?? 'null') ?? [];
  if (![width, height].every(n => Number.isFinite(n) && n > 0 && n <= 100000) ||
      !Number.isFinite(scale) || scale <= 0 || scale > 16) throw Error('Invalid preview geometry');
  const data = await readBytes(response, 4 + fitLimit + thumbnailLimit);
  const split = 4 + new DataView(data.buffer, data.byteOffset, data.length).getUint32(0);
  const fit = data.subarray(4, split), thumb = data.subarray(split);
  if (fit.length > fitLimit || thumb.length > thumbnailLimit) throw Error('Preview exceeds size limit');
  const expected = [Math.ceil(width * scale), Math.ceil(height * scale)];
  if (!pngSize(fit).every((n, index) => n === expected[index] && n <= 2048) ||
      !pngSize(thumb).every(n => n > 0 && n <= 192)) throw Error('Unexpected preview dimensions');
  return { width, height, scale, fit, thumb, name };
}

const dueJob = `UPDATE review_preview_jobs SET state='queued', lease_until=? WHERE revision=(
  SELECT q.revision FROM review_preview_jobs q JOIN revisions r ON r.id=q.revision
  WHERE q.state IN ('queued','partial') AND q.available_at<=? AND q.lease_until<=?
  ORDER BY q.available_at, r.created DESC, q.revision LIMIT 1
) AND NOT EXISTS(SELECT 1 FROM review_preview_jobs WHERE state='queued' AND lease_until>?)
RETURNING revision,next_page,attempts,stored_bytes`;

// Fill legacy previews only when the preview queue is idle. No PNG rewrites.
async function namePreparedSheets(db, renderPage) {
  const now = Date.now(), deadline = now + 45000;
  const row = await db.prepare(`SELECT p.revision,r.pages,a.bytes,r.asset FROM review_prepared_pages p
    JOIN review_preview_jobs j ON j.revision=p.revision AND j.state='ready'
    JOIN revisions r ON r.id=p.revision JOIN active_documents d ON d.id=r.doc
    JOIN assets a ON a.key=r.asset AND a.ready=1
    WHERE p.sheet_number IS NULL AND p.name_after<=?
      AND NOT EXISTS(SELECT 1 FROM review_preview_jobs WHERE state='queued' AND lease_until>?)
    ORDER BY p.name_after,p.revision,p.page LIMIT 1`).bind(now,now).first();
  if (!row || !idPattern.test(row.revision) || row.asset !== `revisions/${row.revision}/original.pdf`) return;
  const { revision, pages, bytes } = row;
  const {results} = await db.prepare(`SELECT page FROM review_prepared_pages WHERE revision=?
    AND sheet_number IS NULL AND name_after<=? ORDER BY page LIMIT 40`).bind(revision,now).all();
  let consecutiveFailures = 0;
  for (const {page} of results) {
    if (Date.now()+500 >= deadline) break;
    const claim = await db.prepare(`UPDATE review_prepared_pages SET name_after=?
      WHERE revision=? AND page=? AND sheet_number IS NULL AND name_after<=? RETURNING page`)
      .bind(now+600000,revision,page,now).first();
    if (!claim) continue;
    let phase = 'render';
    try {
      const request = () => renderPage({revision, pages, bytes, page, namesOnly:true}, AbortSignal.timeout(deadline-Date.now()));
      let response = await request();
      // The private container connection may close between sequential reads.
      // Retry one idempotent read, respecting admission and the original deadline.
      if (response.status === 503 && !response.headers.has('X-Review-Queue') && Date.now()+1500 < deadline) {
        await response.body?.cancel();
        await new Promise(resolve=>setTimeout(resolve,250));
        response = await request();
      }
      if (!response.ok) {
        console.warn('Review sheet naming will retry', {status:response.status});
        if ((response.status === 422 || response.status === 503) && !response.headers.has('X-Review-Queue') &&
            ++consecutiveFailures < 2) continue;
        break;
      }
      phase = 'decode';
      const name = JSON.parse(new TextDecoder().decode(await readBytes(response,4096)));
      phase = 'save';
      await db.prepare(`UPDATE review_prepared_pages SET sheet_number=?,sheet_title=?
        WHERE revision=? AND page=? AND sheet_number IS NULL`).bind(...sheetFields(name),revision,page).run();
      consecutiveFailures = 0;
    } catch {
      console.warn('Review sheet naming will retry', {phase});
      break;
    }
  }
}

export async function prepareDueRevision(env, renderPage, preferred, budgetMs = 85000) {
  const db = env.DB.withSession('first-primary');
  const started = Date.now(), lease = started + 120000, deadline = started + budgetMs;
  const statement = preferred ? dueJob.replace('WHERE q.state', 'WHERE q.revision=? AND q.state') : dueJob;
  const job = await db.prepare(statement)
    .bind(lease, ...(preferred ? [preferred] : []), started, started, started).first();
  if (!job) {
    if (!preferred) await namePreparedSheets(db, renderPage);
    return;
  }
  const { revision } = job;
  const row = await db.prepare(`SELECT r.pages,r.asset,a.bytes FROM revisions r JOIN assets a ON a.key=r.asset AND a.ready=1
    WHERE r.id=?`).bind(revision).first();
  let cursor = job.next_page, saved = job.stored_bytes, completed = 0, remaining = 1;
  let rendererBusy = false;
  const failures = {};
  if (row && idPattern.test(revision) && row.asset === `revisions/${revision}/original.pdf`) {
    const { results } = await db.prepare('SELECT page FROM review_prepared_pages WHERE revision=?').bind(revision).all();
    const ready = new Set(results.map(item => item.page));
    const missing = [];
    const first = cursor >= 1 && cursor <= row.pages ? cursor : 1;
    for (let offset = 0; offset < row.pages; offset++) {
      const page = (first + offset - 1) % row.pages + 1;
      if (!ready.has(page)) missing.push(page);
    }
    remaining = missing.length;
    for (const page of missing.slice(0, 40)) {
      if (Date.now() + 1000 >= deadline) break;
      cursor = page % row.pages + 1;
      try {
        // Keep room for a lossless overview of every remaining sheet, including legacy jobs near their limit.
        const pageBudget = Math.min(fitLimit + thumbnailLimit, revisionLimit - saved - (remaining - 1) * minimumPageBudget);
        const response = await renderPage({
          revision, bytes: row.bytes, pages: row.pages, page, pageBudget, reduced: job.attempts > 0
        }, AbortSignal.timeout(deadline - Date.now()));
        if (response.status === 425 || (response.status === 503 && response.headers.get('X-Review-Queue') === 'busy')) {
          // The container is busy or the source is still staging. Resume with the same sheet.
          cursor = page;
          rendererBusy = true;
          break;
        }
        if (!response.ok) {
          failures[response.status] = (failures[response.status] ?? 0) + 1;
          continue;
        }
        const { width, height, scale, fit, thumb, name } = await readPreparedPage(response);
        const size = fit.length + thumb.length;
        if (size > pageBudget) throw Error('Preview exceeds page budget');
        const writes = await Promise.allSettled([
          env.FILES.put(imageKey(revision, page, 'fit'), fit),
          env.FILES.put(imageKey(revision, page, 'thumb'), thumb)
        ]);
        if (writes.some(write => write.status === 'rejected')) throw Error('Preview storage unavailable');
        await db.batch([
          db.prepare(`INSERT OR IGNORE INTO review_prepared_pages(revision,page,width,height,scale,sheet_number,sheet_title)
            SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM review_preview_jobs WHERE revision=? AND lease_until=?)`)
            .bind(revision, page, width, height, scale, ...sheetFields(name), revision, lease),
          db.prepare(`UPDATE review_preview_jobs SET next_page=?,attempts=0,stored_bytes=? WHERE revision=? AND lease_until=?`)
            .bind(cursor, saved + size, revision, lease)
        ]);
        saved += size;
        completed++;
        remaining--;
      } catch {
        failures.processing = (failures.processing ?? 0) + 1;
        // Keep the sheet in the rotation if rendering, validation, or storage failed.
      }
    }
  }
  if (Object.keys(failures).length) console.warn('Review sheets scheduled for retry', { completed, remaining, failures });
  const attempts = completed ? 0 : rendererBusy ? job.attempts : Math.min(job.attempts + 1, 2);
  await db.prepare(`UPDATE review_preview_jobs SET state=?,next_page=?,attempts=?,available_at=?,lease_until=0
    WHERE revision=? AND lease_until=?`).bind(remaining ? 'queued' : 'ready', cursor, attempts,
    Date.now() + (remaining && (!completed || rendererBusy) ? retryDelay : 0), revision, lease).run();
}
