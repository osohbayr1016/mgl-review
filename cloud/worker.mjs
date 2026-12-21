import { finish, login, logout, sessionHash, who } from './auth.mjs';
import { authorizeEmbed, erpEnabled, erpOrigin, erpStart } from './erp-auth.mjs';
import { attachmentLimit, pdfLimit, singlePdfLimit } from './files.mjs';
import { HttpError, idPattern, readJson, require, secure } from './http.mjs';
import * as review from './review.mjs';
import { completePDFUpload, startPDFUpload, uploadPDFPart } from './pdf-uploads.mjs';
import { deliverNotice } from './erp-notices.mjs';
import { renderRevision } from './native-render.mjs';
import { preparedPage, retryPreparation } from './prepared-pages.mjs';
import { createFolder, deleteFolder, folders, moveDocuments, renameFolder } from './folders.mjs';
import { react, readReactions } from './reactions.mjs';
import { readLayers, writeLayers } from './layers.mjs';
import { reviewSheet, reviewers, sheetReviews } from './sheet-reviews.mjs';

function room(env, documentId) {
  return env.REVIEW_ROOMS.get(env.REVIEW_ROOMS.idFromName(documentId));
}

function signalChange(env, ctx, documentId, deleted = false) {
  if (!env.REVIEW_ROOMS || !documentId) return;
  ctx.waitUntil(room(env, documentId).fetch('https://review-room/change', { method: 'POST',
    headers: deleted ? { 'X-Review-Deleted':'1' } : {} })
    .catch(() => console.warn('Review live signal unavailable')));
}

function startPreviewPreparation(env, ctx, revision) {
  if (!env.NATIVE_RENDER) return;
  ctx.waitUntil(env.NATIVE_RENDER.fetch(`https://native-render/prepare/${revision}`, { method: 'POST' })
    .then(response => {
      if (!response.ok) console.warn('Review preview preparation is pending');
    }).catch(() => console.warn('Review preview preparation is pending')));
}

async function serve(request, env, url, ctx) {
  const path = url.pathname;
  const method = request.method;
  const read = method === 'GET' || method === 'HEAD';
  if (read && !path.startsWith('/api/') && path !== '/healthz') return env.ASSETS.fetch(request);
  require(env.DB && env.FILES, 503, 'Storage unavailable');
  const db = env.DB.withSession('first-primary');
  const erp = erpEnabled(env);
  if (read && path === '/healthz') {
    const [schema] = await Promise.all([
      db.prepare('SELECT id FROM pdf_uploads LIMIT 0').all(),
      db.prepare('SELECT page,sheet_number,sheet_title,name_after FROM review_prepared_pages LIMIT 0').all(),
      db.prepare('SELECT deleted_at,revit_target FROM issues LIMIT 0').all(),
      db.prepare('SELECT id FROM shared_markups LIMIT 0').all(),
      db.prepare('SELECT fd.doc FROM review_folders f JOIN folder_documents fd ON fd.folder=f.id LIMIT 0').all(),
      db.prepare('SELECT folder,version FROM folder_renames LIMIT 0').all(),
      db.prepare('SELECT doc,folder FROM catalog_locations LIMIT 0').all(),
      db.prepare('SELECT doc FROM batch_document_uploads LIMIT 0').all(),
      db.prepare('SELECT revision FROM review_reactions LIMIT 0').all(),
      db.prepare('SELECT revision FROM review_layers LIMIT 0').all(),
      db.prepare('SELECT revision FROM current_sheet_reviews LIMIT 0').all(),
      db.prepare('SELECT comment FROM comment_mentions LIMIT 0').all(),
      db.prepare('SELECT version,edited_at FROM visible_comments LIMIT 0').all(),
      db.prepare('SELECT d.id FROM active_documents d, active_folders f LIMIT 0').all(),
      env.FILES.list({ prefix: 'system/', limit: 1 })
    ]);
    require(schema?.success, 503, 'Storage unavailable');
    if (env.NATIVE_RENDER) await db.prepare('SELECT page FROM native_raster_pages LIMIT 0').all();
    if (erp) require(await env.ERP_AUTH?.health(), 503, 'ERP authentication unavailable');
    if (erp && env.REVIEW_ROOMS) {
      await db.prepare('SELECT issue FROM erp_notices LIMIT 0').all();
      require(await env.ERP_AUTH.deliverNotice(null) === 'skipped', 503, 'ERP notifications unavailable');
    }
    return Response.json({ status: 'ok', database: 'd1', files: 'r2', ...(erp ? { auth: 'erp' } : {}) });
  }
  if (read && path === '/api/auth/config') return Response.json({ mode: erp ? 'erp' : 'cloud', pdfLimit, singlePdfLimit, attachmentLimit });
  if (method === 'GET' && erp && path === '/api/auth/erp/start') return erpStart(url);
  if (!read) {
    require(request.headers.get('X-MGL-Review') === '1', 403, 'Missing request protection');
    const origin = request.headers.get('Origin');
    require(!origin || origin === url.origin, 403, 'Invalid request origin');
  }
  if (method === 'POST' && path === '/api/login') {
    require(!erp, 404, 'Sign in with MGL ERP');
    return login(db, request);
  }
  if (method === 'POST' && erp && path === '/api/auth/erp/callback') return finish(db, request, env);
  if (method === 'POST' && erp && path === '/api/auth/erp/embed') {
    require(request.headers.get('Origin') === url.origin, 403, 'Invalid request origin');
    return authorizeEmbed(db, request, env);
  }
  if (method === 'POST' && path === '/api/logout') return logout(db, request, env);

  const [, , group, id, operation, file, extra] = path.split('/');
  const includeDirectory = ['bootstrap', 'employees', 'upload'].includes(group) ||
    (group === 'documents' && operation === 'mentionable') ||
    (group === 'issues' && ['comments', 'screenshots'].includes(operation) && ['POST','PATCH'].includes(method)) ||
    (method === 'POST' && (group === 'pdf-uploads' || (group === 'documents' && operation === 'issues')));
  const actor = await who(db, request, env, includeDirectory);
  const query = url.searchParams;
  if (actor.embedProject) {
    const catalog = method === 'GET' && ['/api/bootstrap', '/api/documents'].includes(path);
    const upload = method === 'POST' && ['/api/folders', '/api/upload', '/api/pdf-uploads'].includes(path);
    const multipart = (method === 'PUT' && /^\/api\/pdf-uploads\/[a-f0-9]{32}\/parts\/\d+$/.test(path)) ||
      (method === 'POST' && /^\/api\/pdf-uploads\/[a-f0-9]{32}\/complete$/.test(path));
    require(catalog || upload || multipart, 403, 'Open the full Review workspace for this action');
    if (path === '/api/bootstrap') query.delete('open');
  }
  if (read && path === '/api/revit/MglReviewBridge.zip') {
    const asset = await env.ASSETS.fetch(request);
    require(asset.ok && asset.headers.get('Content-Type')?.includes('zip'), 404, 'Add-in unavailable');
    return asset;
  }
  if (method === 'GET' && path === '/api/revit/corrections') {
    return Response.json(await review.revitCorrections(db, actor, query.get('after') ?? ''));
  }
  if (method === 'GET' && group === 'documents' && idPattern.test(id ?? '') && operation === 'live' && !file) {
    require(env.REVIEW_ROOMS, 404, 'Live rooms unavailable');
    require(request.headers.get('Upgrade')?.toLowerCase() === 'websocket' && request.headers.get('Origin') === url.origin, 403, 'Invalid live connection');
    await review.member(db, id, actor);
    return room(env, id).fetch('https://review-room/connect', { headers: {
      Upgrade: 'websocket', 'X-Review-Document': id, 'X-Review-Session': await sessionHash(request),
      'CF-Connecting-IP': request.headers.get('CF-Connecting-IP') ?? 'unknown'
    } });
  }
  if (group === 'pdf-uploads' && method === 'POST' && !id) {
    return Response.json(await startPDFUpload(db, env.FILES, actor, query, await readJson(request)));
  }
  if (group === 'pdf-uploads' && idPattern.test(id ?? '') && !extra) {
    if (method === 'PUT' && operation === 'parts' && file) return Response.json(await uploadPDFPart(db, env.FILES, request, actor, id, file));
    if (method === 'POST' && operation === 'complete' && !file) {
      const result = await completePDFUpload(db, env.FILES, actor, id);
      signalChange(env, ctx, result.document);
      startPreviewPreparation(env, ctx, result.revision);
      return Response.json(result);
    }
  }
  if (group === 'revisions' && idPattern.test(id ?? '') && path === `/api/revisions/${id}/reactions`) {
    const revision = await review.revision(db,id,actor);
    if (read) return Response.json(await readReactions(db,revision));
    if (method === 'PUT') {
      const updated = await react(db,revision,actor,await readJson(request));
      signalChange(env,ctx,revision.doc);
      return Response.json(updated);
    }
  }
  if (read && path === '/api/reviewers') {
    return Response.json(await reviewers(db, actor, query.get('revision')));
  }
  if (group === 'revisions' && idPattern.test(id ?? '') && path === `/api/revisions/${id}/reviews`) {
    const revision = await review.revision(db, id, actor);
    if (read) return Response.json(await sheetReviews(db, revision, query));
    if (method === 'PUT') {
      const saved = await reviewSheet(db, revision, actor, await readJson(request));
      signalChange(env, ctx, revision.doc);
      return Response.json(saved);
    }
  }
  if (group === 'revisions' && idPattern.test(id ?? '') && path === `/api/revisions/${id}/layers`) {
    const revision = await review.revision(db,id,actor);
    if (read) return Response.json(await readLayers(db,revision,actor));
    if (method === 'PUT') {
      const updated = await writeLayers(db,revision,actor,await readJson(request));
      if (updated.document_id) signalChange(env,ctx,revision.doc);
      return Response.json(updated);
    }
  }
  if (group === 'revisions' && idPattern.test(id ?? '') && !file && read) {
    if (operation === 'original' || operation === 'manifest') return review.revisionAsset(db, env.FILES, request, id, actor, operation === 'original');
  }
  if (group === 'revisions' && idPattern.test(id ?? '') && operation === 'prepared' && file && extra && read) {
    require(path === `/api/revisions/${id}/prepared/${file}/${extra}`, 404, 'Preview not found');
    return preparedPage(env.FILES, await review.revision(db, id, actor), file, extra, method);
  }
  if (method === 'POST' && group === 'revisions' && idPattern.test(id ?? '') && operation === 'prepare' && !file) {
    await review.revision(db, id, actor);
    require(env.NATIVE_RENDER, 503, 'PDF preparation is unavailable');
    await retryPreparation(db, id);
    startPreviewPreparation(env, ctx, id);
    return Response.json({ accepted: true }, { status: 202 });
  }
  if (method === 'POST' && group === 'revisions' && idPattern.test(id ?? '') && operation === 'raster' && !file) {
    return renderRevision(db, env.NATIVE_RENDER, request, id, await review.revision(db, id, actor, true), ctx);
  }
  if (group === 'markups' && idPattern.test(id ?? '') && operation === 'image' && !file && read) {
    return review.markupImage(db, env.FILES, request, id, actor);
  }
  if (group === 'issues' && idPattern.test(id ?? '') && operation === 'attachments' && idPattern.test(file ?? '') && !extra && read) {
    return review.downloadAttachment(db, env.FILES, request, id, file, actor);
  }
  let result;
  if (['PATCH','DELETE'].includes(method) && idPattern.test(id ?? '') && idPattern.test(file ?? '') &&
      path === `/api/issues/${id}/comments/${file}`) {
    result = await review.changeComment(db, id, file, actor, await readJson(request), method === 'DELETE');
  }
  if (method === 'PATCH' && idPattern.test(id ?? '') && path === `/api/folders/${id}`) {
    result = await renameFolder(db, id, actor, await readJson(request));
  }
  if (method === 'DELETE' && idPattern.test(id ?? '') && path === `/api/${group}/${id}`) {
    if (group === 'documents') result = await review.deleteDocument(db, id, actor, await readJson(request));
    if (group === 'folders') result = await deleteFolder(db, id, actor, await readJson(request));
  }
  switch (`${method} ${group}/${id ?? ''}/${operation ?? ''}`) {
    case 'GET bootstrap//':
      result = await review.bootstrap(db, actor, { open: query.get('open') === '1',
        issue: query.get('issue'), document: query.get('document') });
      result.live = Boolean(env.REVIEW_ROOMS);
      break;
    case 'GET me//': result = review.profile(actor); break;
    case 'GET employees//': result = (await review.bootstrap(db, actor)).employees; break;
    case 'GET documents//': result = await review.documents(db, actor); break;
    case 'POST documents/move/': {
      await moveDocuments(db, actor, await readJson(request));
      const [drawings, visibleFolders] = await Promise.all([review.documents(db, actor), folders(db, actor)]);
      result = { documents: drawings, folders: visibleFolders };
      break;
    }
    case 'POST folders//': result = await createFolder(db, actor, await readJson(request)); break;
    case 'GET my-work//':
      result = await (query.get('history') === '1' ? review.myWorkHistory(db, actor) : review.myWork(db, actor));
      break;
    case 'GET notifications//': result = await review.notifications(db, actor, query.get('details') === '1'); break;
    case 'POST upload//': result = await review.upload(db, env.FILES, request, url, actor); break;
  }
  if (!file && result === undefined && group === 'notifications' && id && operation === 'read' && method === 'POST') {
    result = await review.readNotification(db, actor, decodeURIComponent(id));
  }
  if (!file && result === undefined && idPattern.test(id ?? '')) {
    switch (`${method} ${group}/${operation ?? ''}`) {
      case 'GET documents/workspace': result = await review.workspace(db, id, actor, query.get('revision')); break;
      case 'GET documents/members': result = await review.members(db, id, actor); break;
      case 'GET documents/mentionable': result = await review.mentionable(db, id, actor); break;
      case 'GET documents/revisions': result = await review.listRevisions(db, id, actor); break;
      case 'GET documents/markups': result = await review.listMarkups(db, id, actor, query.getAll('id')); break;
      case 'POST documents/markups': result = await review.createMarkup(db, id, actor, await readJson(request), env.FILES); break;
      case 'PATCH markups/': result = await review.changeMarkup(db, id, actor, await readJson(request)); break;
      case 'DELETE markups/': result = await review.changeMarkup(db, id, actor, await readJson(request), true); break;
      case 'GET documents/issues': result = await review.listIssues(db, id, actor); break;
      case 'GET documents/issue-delta': result = await review.listIssues(db, id, actor, query.getAll('id')); break;
      case 'GET documents/changes':
        result = await review.changes(db, id, actor, query.get('after'));
        if (result.events && query.get('markups') !== '1') result.events = result.events.filter(e => e.kind !== 'markup');
        // Older tabs treat every non-revision ref as an issue ID.
        if (result.events && query.get('reviews') !== '1') result.events = result.events.filter(e => e.kind !== 'sheet_review');
        if (result.events && query.get('reactions') !== '1') result.events = result.events.filter(e => e.kind !== 'reaction');
        if (result.events && query.get('layers') !== '1') result.events = result.events.filter(e => e.kind !== 'layers');
        break;
      case 'POST documents/issues': result = await review.assign(db, id, actor, await readJson(request), env.FILES); break;
      case 'GET issues/': result = await review.getIssue(db, id, actor); break;
      case 'PUT issues/revit': result = await review.setRevitTarget(db, id, actor, await readJson(request)); break;
      case 'DELETE issues/markup': result = await review.deleteMarkup(db, id, actor, await readJson(request)); break;
      case 'DELETE issues/task-mark': result = await review.removeTaskMark(db, id, actor, await readJson(request)); break;
      case 'PATCH issues/markup': result = await review.edit(db, id, actor, await readJson(request)); break;
      case 'POST issues/transition': result = await review.transition(db, id, actor, await readJson(request)); break;
      case 'POST issues/comments': result = await review.comment(db, id, actor, await readJson(request)); break;
      case 'POST issues/screenshots': result = await review.comment(db, id, actor, await readJson(request, 768 * 1024), env.FILES); break;
      case 'POST issues/attachments': result = await review.attach(db, env.FILES, request, id, actor, query.get('name') ?? 'attachment'); break;
    }
  }
  require(result !== undefined, 404, 'Not found');
  if (!read) {
    signalChange(env, ctx, result.document_id ?? result.document, group === 'documents' && method === 'DELETE');
    if (group === 'upload') startPreviewPreparation(env, ctx, result.revision);
    const notice = (group === 'documents' && operation === 'issues') || (group === 'issues' && operation === 'transition');
    if (notice && erp) ctx.waitUntil(deliverNotice(db, env.ERP_AUTH, result.id, result.version)
      .catch(() => console.warn('Review ERP notice is pending retry')));
  }
  return Response.json(result);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const tls = url.protocol === 'https:';
    const local = env.ALLOW_LOCAL === '1' && ['localhost', '127.0.0.1'].includes(url.hostname);
    let response;
    try {
      require((tls && url.hostname === env.PRODUCTION_HOST) || local, 404, 'Not found');
      response = await serve(request, env, url, ctx);
    } catch (error) {
      if (error instanceof HttpError) response = Response.json({ detail: error.message }, { status: error.status, headers: error.headers });
      else if (error.message?.includes('Catalog item deleted')) response = Response.json({ detail:'PDF or folder deleted' }, { status:409 });
      else if (error instanceof URIError) response = Response.json({ detail: 'Invalid URL' }, { status: 400 });
      else if (/Layer selection changed|Locked markup layer|Unknown markup layer/.test(error.message)) {
        response = Response.json({detail:'Layer locked, removed or selection changed. Check Layers and try again.'}, {status:409});
      }
      else {
        console.error('MGL Review request failed', error);
        response = Response.json({ detail: 'Temporarily unavailable' }, { status: 503 });
      }
    }
    if (response.status === 101) return response;
    if (request.method === 'HEAD' && response.body) response = new Response(null, { status: response.status, headers: response.headers });
    const immutable = /^\/static\/(pdfjs|pdfium)\/[a-f0-9]{20}\//.test(url.pathname) && (response.ok || response.status === 304);
    const framed = response.ok && erpEnabled(env) && ['GET', 'HEAD'].includes(request.method) &&
      /^\/embed\/[1-9][0-9]{0,14}(?:\/folders\/[a-f0-9]{32})?\/?$/.test(url.pathname);
    return secure(response, tls, immutable, framed ? erpOrigin : null);
  }
};
