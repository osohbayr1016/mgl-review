import { checkedShape, checkedTaskShape, taskShapes } from '../web/markup-model.mjs';
import { idPattern, newId, nonempty, now, readBytes, require, unixNow } from './http.mjs';
import { attachmentLimit, downloadFile, openPDFBody, publishFile, singlePdfLimit } from './files.mjs';
import { syncEmployee, syncEmployees } from './erp-auth.mjs';
import { preparationStateColumn, preparedPagesColumn } from './prepared-pages.mjs';
import { documentVersion, folders, permitFolderUpload, projectArgs, projectScope as scopeForProject } from './folders.mjs';
import { publishedBatchUpload, recordBatchUpload } from './upload-keys.mjs';
import { layerColumn } from './layers.mjs';
import { latestRevision, reviewSummary } from './sheet-reviews.mjs';

const nativePages = `(SELECT json_group_array(n.page) FROM native_raster_pages n WHERE n.revision=r.id) AS native_pages`;
// Revisions are append-only. Use publication order even when two uploads share a timestamp.
const revisionRows = `FROM revisions r
  JOIN assets a ON a.key=r.asset AND a.ready=1 WHERE r.doc=? ORDER BY r.rowid DESC`;
const revisionColumns = 'r.id,r.doc,r.author,r.created,r.pages,a.bytes,ROW_NUMBER() OVER (ORDER BY r.rowid) AS pdf_version';
const pdfVersion = `(SELECT COUNT(*) FROM revisions v JOIN assets a ON a.key=v.asset AND a.ready=1 WHERE v.doc=d.id)`;
const revisionList = `SELECT ${revisionColumns} ${revisionRows}`;
const issueColumns = `id,document_id,revision_id,page,instruction,shape,assignee,reviewer,priority,due,status,layer_id,
  version,evidence_revision,evidence_attachment,rejection_reason,revit_target,correction_number`;
const projectJoin = 'LEFT JOIN document_projects p ON p.doc=d.id';
const projectScope = scopeForProject('p.erp_project');

export function markup(body) {
  const instruction = nonempty(body.instruction, 4000, 'instruction');
  const priority = body.priority ?? 'normal';
  require(['low', 'normal', 'high', 'urgent'].includes(priority), 400, 'Invalid priority');
  const due = body.due ?? null;
  if (due !== null) {
    require(typeof due === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(due) && !due.startsWith('0000') &&
      Number.isFinite(Date.parse(due)) && new Date(due).toISOString().slice(0, 10) === due, 400, 'Invalid deadline');
  }
  let shape;
  try { shape = checkedTaskShape(body.shape); }
  catch (error) { require(false, 400, error.message); }
  return { instruction, priority, due, shape };
}

export function readMarkupImage(encoded) {
  return readJPEG(encoded, 65536, 768);
}

function readJPEG(encoded, maxBytes, maxEdge) {
  require(typeof encoded === 'string' && encoded.length <= Math.ceil(maxBytes / 3) * 4 && /^[A-Za-z0-9+/]+={0,2}$/.test(encoded),
    400, 'Choose a JPEG image');
  let image;
  try {
    const binary = atob(encoded);
    image = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) image[i] = binary.charCodeAt(i);
  } catch { require(false, 400, 'Invalid JPEG'); }
  require(image.length >= 4 && image.length <= maxBytes && image[0] === 255 && image[1] === 216 &&
    image.at(-2) === 255 && image.at(-1) === 217, 400, 'Invalid JPEG');
  const view = new DataView(image.buffer);
  for (let offset = 2; offset + 4 < image.length;) {
    if (image[offset++] !== 255) break;
    while (image[offset] === 255) offset++;
    const marker = image[offset++];
    if (marker === 0xda || marker === 0xd9 || offset + 2 > image.length) break;
    const length = view.getUint16(offset);
    if (length < 2 || offset + length > image.length) break;
    if ((marker === 0xc0 || marker === 0xc2) && length >= 8) {
      const height = view.getUint16(offset + 3), width = view.getUint16(offset + 5);
      require(width >= 1 && height >= 1 && width <= maxEdge && height <= maxEdge, 400, 'Image is too large');
      return image;
    }
    offset += length;
  }
  require(false, 400, 'Invalid JPEG');
}

function issueJSON({ revit_target, ...row }) {
  const shape = JSON.parse(row.shape);
  return { ...row, revit: revit_target ? JSON.parse(revit_target) : null,
    shape, anchor: shape.points[0], comments: [], attachments: [], history: [], activity: [] };
}

function issueQueries(db, doc, refs = null) {
  const filter = 'document_id=? AND deleted_at IS NULL' + (refs ? ' AND id IN (SELECT value FROM json_each(?))' : '');
  const ids = `SELECT id FROM issues WHERE ${filter}`;
  const args = refs ? [doc, JSON.stringify(refs)] : [doc];
  return [
    db.prepare(`SELECT ${issueColumns} FROM issues JOIN correction_numbers n ON n.issue=issues.id
      WHERE ${filter} ORDER BY correction_number`).bind(...args),
    db.prepare(`SELECT id,issue,actor,text,created,version,edited_at,
      (SELECT a.id FROM attachments a WHERE a.id=comments.id AND a.issue=comments.issue AND a.actor=comments.actor) AS screenshot,
      (SELECT json_group_array(json(ranges)) FROM comment_mentions WHERE comment=comments.id) AS mentions
      FROM visible_comments comments WHERE issue IN (${ids}) ORDER BY created,position`).bind(...args),
    db.prepare(`SELECT id,issue,actor,name,created FROM visible_attachments WHERE issue IN (${ids}) ORDER BY created,id`).bind(...args),
    db.prepare(`SELECT issue,body FROM issue_events WHERE issue IN (${ids}) ORDER BY issue,version`).bind(...args)
  ];
}

function assembleIssues(results) {
  const issues = new Map(results[0].results.map(row => [row.id, issueJSON(row)]));
  for (const [index, name, kind] of [[1, 'comments', 'comment'], [2, 'attachments', 'attachment']]) {
    for (const { issue, ...row } of results[index].results) {
      const item = issues.get(issue);
      if (kind === 'comment') row.mentions = JSON.parse(row.mentions).flat().sort((a,b) => a.start - b.start);
      item[name].push(row);
      item.activity.push({ actor: row.actor, created: row.created, kind, ref: row.id });
    }
  }
  for (const { issue, body } of results[3].results) issues.get(issue).history.push(JSON.parse(body));
  return [...issues.values()];
}

export function profile(actor) {
  const { id, name, role, projects = null, projectNames = null } = actor;
  if (actor.correctionOnly) return { id, name, role, projects: {}, projectNames: {} };
  return { id, name, role, projects, projectNames };
}

export async function documents(db, actor) {
  const { results } = await db.prepare(`SELECT d.*,p.erp_project,loc.folder AS folder_id,${documentVersion} AS version,${pdfVersion} AS pdf_version,${reviewSummary}
    FROM members m JOIN active_documents d ON d.id=m.doc ${projectJoin} ${latestRevision}
    JOIN catalog_locations loc ON loc.doc=d.id
    WHERE m.actor=? AND ${projectScope} ORDER BY d.title,d.id`).bind(actor.id, ...projectArgs(actor)).all();
  return results.map(({review_summary,...drawing}) => ({...drawing,review:JSON.parse(review_summary)}));
}

export async function deleteDocument(db, id, actor, { version }) {
  require(actor.role === 'reviewer', 403, 'Reviewer required');
  require(Number.isSafeInteger(version) && version >= 0, 400, 'Invalid drawing version');
  const drawing = await member(db, id, actor);
  require(drawing.owner === actor.id, 403, 'Drawing owner required');
  const result = await db.prepare(`INSERT INTO deleted_documents(doc,actor,deleted_at,version)
    SELECT d.id,d.owner,?,? FROM members m JOIN active_documents d ON d.id=m.doc ${projectJoin}
    WHERE d.id=? AND m.actor=? AND d.owner=m.actor AND ${projectScope} AND ${documentVersion}=? RETURNING doc`)
    .bind(now(), version, id, actor.id, ...projectArgs(actor), version).first();
  require(result?.doc === id, 409, 'PDF changed or unavailable. Refresh the list.');
  return { document_id: id };
}

export async function bootstrap(db, actor, { open = false, issue = null, document = null } = {}) {
  const [people, drawings, visibleFolders, linked] = await Promise.all([
    actor.employees ?? db.prepare('SELECT id,name,role FROM accounts WHERE expires>? ORDER BY name,id').bind(unixNow()).all().then(result => result.results),
    documents(db, actor),
    folders(db, actor),
    open && issue && idPattern.test(issue) ? issueRow(db, issue, actor).catch(error => {
      if (error.status !== 404) throw error;
      return null;
    }) : null
  ]);
  const result = { me: profile(actor), employees: people, documents: drawings, folders: visibleFolders, renderer: 'browser' };
  if (actor.correctionOnly) {
    const { results: shared } = await db.prepare(`SELECT DISTINCT p.erp_project,m.actor FROM members m
      JOIN document_projects p ON p.doc=m.doc WHERE m.doc IN (SELECT value FROM json_each(?))`)
      .bind(JSON.stringify(drawings.map(drawing => drawing.id))).all();
    const peers = new Set([actor.id]);
    for (const { erp_project: project, actor: id } of shared) {
      if (!actor.projects[project]?.includes(id)) continue;
      (result.me.projects[project] ??= []).push(id);
      result.me.projectNames[project] = actor.projectNames[project];
      peers.add(id);
    }
    const management = people.filter(person => person.management === true);
    for (const [project, members] of Object.entries(result.me.projects)) {
      const allowed = new Set(actor.projects[project]);
      const recipients = new Set(members);
      for (const person of management) {
        if (!allowed.has(person.id)) continue;
        recipients.add(person.id);
        peers.add(person.id);
      }
      result.me.projects[project] = [...recipients];
    }
    result.employees = people.filter(person => peers.has(person.id));
  }
  if (!open) return result;
  if (issue) result.linked = { error: 'Correction not found' };
  const requested = document ?? linked?.document_id;
  const drawing = requested === undefined && !issue ? drawings[0] : drawings.find(item => item.id === requested);
  if (!drawing) return result;
  const correction = linked?.document_id === drawing.id ? linked : null;
  result.workspace = await workspaceSnapshot(db, drawing.id, correction?.revision_id);
  result.documentId = drawing.id;
  if (correction) result.linked = result.workspace.issues.find(item => item.id === correction.id) ?? result.linked;
  return result;
}

export async function member(db, doc, actor) {
  const row = await db.prepare(`SELECT d.*,p.erp_project FROM members m JOIN active_documents d ON d.id=m.doc ${projectJoin}
    WHERE m.doc=? AND m.actor=? AND ${projectScope}`).bind(doc, actor.id, ...projectArgs(actor)).first();
  require(row, 404, 'Drawing not found');
  return row;
}

export async function revision(db, id, actor, withNativePages = false) {
  const row = await db.prepare(`SELECT r.*,a.bytes${withNativePages ? `,${nativePages},${preparedPagesColumn},${preparationStateColumn},${layerColumn}` : ''} FROM revisions r
    JOIN assets a ON a.key=r.asset AND a.ready=1
    JOIN active_documents d ON d.id=r.doc ${projectJoin} JOIN members m ON m.doc=r.doc WHERE r.id=? AND m.actor=? AND ${projectScope}`)
    .bind(id, actor.id, ...projectArgs(actor)).first();
  require(row, 404, 'Revision not found');
  return row;
}

export async function revisionAsset(db, bucket, request, id, actor, original) {
  const row = await revision(db, id, actor, !original);
  return original ? downloadFile(bucket, row, request, 'application/pdf', 'drawing.pdf') :
    Response.json({ ...pdfManifest(row), ...(row.sha256 ? { source_sha256: row.sha256 } : {}) });
}

function pdfManifest(row) {
  const prepared = JSON.parse(row.prepared_pages ?? '[]');
  const sheet_names = {};
  for (const entry of prepared) {
    const [page,,,,number,title] = entry;
    if (number) sheet_names[page] = { number, title };
    entry.length = 4;
  }
  return { version: 1, renderer: 'browser', total_pages: row.pages, bytes: row.bytes,
    ...(row.layers ? {layers:JSON.parse(row.layers)} : {}),
    native_pages: JSON.parse(row.native_pages ?? '[]'), prepared_pages: prepared, sheet_names,
    preparation_state: row.preparation_state ?? 'partial' };
}

export function uploadInput(query) {
  return { existing: query.get('doc'), title: query.get('title'), project: query.get('project'),
    members: [...new Set(query.getAll('member'))].sort(),
    ...(query.get('share') === 'project' ? { shareProject: true } : {}),
    ...(query.has('folder') || query.has('entry') ? { folder: query.get('folder'), entry: query.get('entry') } : {}) };
}

export function requirePages(pages) {
  require(Number.isInteger(pages) && pages >= 1 && pages <= 200, 400, 'Expected between 1 and 200 PDF pages');
}

export async function permitUpload(db, actor, input) {
  if (actor.embedProject) require(input.existing === null, 403, 'Open the full Review workspace to add a revision');
  if ('folder' in input) {
    require(input.existing === null && idPattern.test(input.entry ?? ''), 400, 'Invalid batch upload');
    if (input.folder !== null) await permitFolderUpload(db, actor, input);
  }
  if (input.existing !== null) return member(db, input.existing, actor);
  require(actor.role === 'reviewer', 403, 'Reviewer required');
  if (actor.projects) require(input.project && Object.hasOwn(actor.projects, input.project), 403, 'Choose a permitted ERP project');
}

function erpProjectPeople(actor, project) {
  const allowed = new Set(actor.projects[project]);
  return actor.employees.filter(person => person.id !== actor.id && allowed.has(person.id) &&
    (person.role === 'employee' || person.role === 'reviewer'));
}

function canWorkOnCorrection(actor) {
  return actor.role === 'employee' || (actor.role === 'reviewer' && actor.projects != null);
}

export async function uploadStatements(db, actor, input, doc) {
  await permitUpload(db, actor, input);
  const statements = [];
  if (input.existing === null) {
    const title = nonempty(input.title, 240, 'drawing name');
    let ids = input.members;
    const project = actor.projects ? input.project : null;
    require(input.shareProject || ids.length <= 30, 400, 'Too many members');
    if (project) {
      const eligible = erpProjectPeople(actor, project).filter(person => !person.correctionOnly);
      const people = input.shareProject ? eligible :
        eligible.filter(person => person.role === 'employee' && ids.includes(person.id));
      require(input.shareProject || people.length === ids.length, 400, 'Choose an active employee on this project');
      if (people.length) statements.push(syncEmployees(db, people));
      ids = people.map(person => person.id);
    } else if (input.shareProject) {
      const { results } = await db.prepare('SELECT id FROM accounts WHERE expires>? AND id<>?')
        .bind(unixNow(), actor.id).all();
      ids = results.map(person => person.id);
    } else {
      const count = await db.prepare(`SELECT COUNT(*) AS n FROM accounts WHERE role='employee' AND expires>?
        AND id IN (SELECT value FROM json_each(?))`).bind(unixNow(), JSON.stringify(ids)).first('n');
      require(count === ids.length, 400, 'Invalid employee');
    }
    statements.push(db.prepare('INSERT OR IGNORE INTO documents(id,title,owner) VALUES(?,?,?)').bind(doc, title, actor.id),
      db.prepare('INSERT OR IGNORE INTO members(doc,actor) SELECT ?,value FROM json_each(?)').bind(doc, JSON.stringify([actor.id, ...ids])));
    if (project) statements.push(db.prepare('INSERT OR IGNORE INTO document_projects(doc,erp_project) VALUES(?,?)').bind(doc, project));
    if (input.folder) statements.push(db.prepare(`INSERT INTO folder_documents(doc,folder,upload_key) VALUES(?,?,?)
      ON CONFLICT(doc) DO NOTHING`).bind(doc, input.folder, input.entry));
    else if (input.entry) statements.push(recordBatchUpload(db, actor, input, doc));
  }
  return statements;
}

export async function upload(db, bucket, request, url, actor) {
  const input = uploadInput(url.searchParams);
  const doc = input.existing ?? newId();
  const rev = newId();
  const key = `revisions/${rev}/original.pdf`;
  const statements = await uploadStatements(db, actor, input, doc);
  const pages = Number(request.headers.get('X-MGL-PDF-Pages'));
  requirePages(pages);
  const length = request.headers.get('Content-Length');
  require(length !== null, 411, 'Content length required');
  require(/^\d+$/.test(length), 400, 'Invalid content length');
  const bytes = Number(length);
  require(bytes <= singlePdfLimit, 413, 'Use multipart upload for this PDF');
  const previous = await publishedBatchUpload(db, actor, input, pages, bytes);
  if (previous) return previous;
  const data = await openPDFBody(request, bytes);
  try {
    await publishFile(db, bucket, { key, author: actor.id, data, bytes, type: 'application/pdf',
      statements: sha256 => [...statements,
        db.prepare('INSERT INTO revisions(id,doc,author,asset,sha256,pages,created) VALUES(?,?,?,?,?,?,?)')
          .bind(rev, doc, actor.id, key, sha256, pages, now())] });
  } catch (error) {
    const completed = await publishedBatchUpload(db, actor, input, pages, bytes);
    if (completed) return completed;
    throw error;
  } finally {
    if (!data.locked) void data.cancel().catch(() => {});
  }
  return { document: doc, revision: rev, pages };
}

export async function workspace(db, doc, actor, explicit) {
  await member(db, doc, actor);
  return workspaceSnapshot(db, doc, explicit);
}

async function workspaceSnapshot(db, doc, explicit) {
  const [people, versions, cursor, markups, ...issues] = await db.batch([
    db.prepare('SELECT actor FROM members WHERE doc=? ORDER BY actor').bind(doc),
    db.prepare(`SELECT ${revisionColumns},${nativePages},${preparedPagesColumn},${preparationStateColumn},${layerColumn} ${revisionRows}`).bind(doc),
    db.prepare('SELECT COALESCE(MAX(seq),0) AS seq FROM journal WHERE doc=?').bind(doc), markupQuery(db, doc), ...issueQueries(db, doc)
  ]);
  const selected = explicit ? versions.results.find(item => item.id === explicit) : versions.results[0];
  require(selected, 404, 'Revision not found');
  return { members: people.results.map(row => row.actor),
    revisions: versions.results.map(({ native_pages, prepared_pages, preparation_state, layers, ...row }) => row), issues: assembleIssues(issues), markups: markups.results.map(sharedMarkup),
    revision: selected.id, manifest: pdfManifest(selected), seq: cursor.results[0].seq };
}

export async function listRevisions(db, doc, actor) {
  await member(db, doc, actor);
  return (await db.prepare(revisionList).bind(doc).all()).results;
}

export async function members(db, doc, actor) {
  await member(db, doc, actor);
  return (await db.prepare('SELECT actor FROM members WHERE doc=? ORDER BY actor').bind(doc).all()).results.map(row => row.actor);
}

export async function listIssues(db, doc, actor, refs = null) {
  await member(db, doc, actor);
  if (refs) require(refs.length >= 1 && refs.length <= 100 && refs.every(id => idPattern.test(id)), 400, 'Invalid issue IDs');
  const queries = issueQueries(db, doc, refs);
  if (refs) queries.push(db.prepare(`SELECT id,document_id,version,deleted_at FROM issues WHERE document_id=?
    AND id IN (SELECT value FROM json_each(?)) AND deleted_at IS NOT NULL`).bind(doc, JSON.stringify(refs)));
  const results = await db.batch(queries);
  const deleted = refs ? results.pop().results : [];
  const issues = assembleIssues(results).concat(deleted);
  require(!refs || issues.length === new Set(refs).size, 404, 'Issue not found');
  return issues;
}

async function issueRow(db, id, actor) {
  const row = await db.prepare(`SELECT i.* FROM issues i JOIN members m ON m.doc=i.document_id JOIN active_documents d ON d.id=m.doc ${projectJoin}
    WHERE i.id=? AND m.actor=? AND i.deleted_at IS NULL AND ${projectScope}`).bind(id, actor.id, ...projectArgs(actor)).first();
  require(row, 404, 'Issue not found');
  return row;
}

export async function getIssue(db, id, actor) {
  const row = await issueRow(db, id, actor);
  return assembleIssues(await db.batch(issueQueries(db, row.document_id, [id])))[0];
}

function markupQuery(db, doc, refs = []) {
  const query = db.prepare(`SELECT id,document_id,revision_id,page,author,instruction,shape,layer_id,version,deleted_at
    FROM shared_markups WHERE document_id=? AND ${refs.length ? 'id IN (SELECT value FROM json_each(?))' : 'deleted_at IS NULL'} ORDER BY rowid`);
  return refs.length ? query.bind(doc, JSON.stringify(refs)) : query.bind(doc);
}

function sharedMarkup(row) {
  if (row.deleted_at) return { id: row.id, document_id: row.document_id, version: row.version, deleted_at: row.deleted_at };
  const shape = JSON.parse(row.shape);
  return { ...row, shape, anchor: shape.points[0], status: 'markup' };
}

export async function listMarkups(db, doc, actor, refs) {
  await member(db, doc, actor);
  require(refs.length <= 100 && refs.every(id => idPattern.test(id)), 400, 'Invalid markup IDs');
  return (await markupQuery(db, doc, refs).all()).results.map(sharedMarkup);
}

function markupContent(body, pages) {
  let shape;
  try { shape = checkedShape(body.shape, pages); }
  catch (error) { require(false, 400, error.message); }
  const text = body.instruction ?? '';
  require(typeof text === 'string' && text.length <= 4000 && body.assignee === undefined, 400, 'Invalid markup details');
  return { shape, instruction: text.trim() };
}

export async function createMarkup(db, doc, actor, body, bucket) {
  require(typeof body.revision === 'string' && idPattern.test(body.revision), 400, 'Invalid revision');
  const original = await revision(db, body.revision, actor);
  require(original.doc === doc && Number.isInteger(body.page) && body.page >= 1 && body.page <= original.pages, 400, 'Invalid revision or page');
  const { shape, instruction } = markupContent(body, original.pages);
  const id = newId(), layer = body.layer_id ?? 'base';
  require(typeof layer === 'string' && (layer === 'base' || idPattern.test(layer)), 400, 'Invalid markup layer');
  if (shape.kind === 'image') shape.image = newId();
  const key = shape.image ? 'attachments/' + shape.image : null;
  const statements = [db.prepare(`INSERT INTO shared_markups(id,document_id,revision_id,page,author,instruction,shape,asset,layer_id,changed)
    VALUES(?,?,?,?,?,?,?,?,?,?)`).bind(id, doc, original.id, body.page, actor.id, instruction, JSON.stringify(shape), key, layer, now())];
  if (key) await publishFile(db, bucket, { key, author: actor.id, data: readMarkupImage(body.image), type: 'image/jpeg', statements });
  else await db.batch(statements);
  return sharedMarkup(await markupQuery(db, doc, [id]).first());
}

async function markupRow(db, id, actor) {
  const row = await db.prepare('SELECT * FROM shared_markups WHERE id=? AND deleted_at IS NULL').bind(id).first();
  require(row, 404, 'Markup not found');
  await member(db, row.document_id, actor);
  return row;
}

export async function markupImage(db, bucket, request, id, actor) {
  const row = await markupRow(db, id, actor);
  require(row.asset && JSON.parse(row.shape).kind === 'image', 404, 'Image not found');
  const asset = await db.prepare('SELECT key AS asset,bytes FROM assets WHERE key=? AND ready=1').bind(row.asset).first();
  require(asset, 404, 'Image not found');
  return downloadFile(bucket, asset, request, 'image/jpeg', 'Markup image.jpg', true);
}

export async function changeMarkup(db, id, actor, body, remove = false) {
  const row = await markupRow(db, id, actor);
  require(row.author === actor.id, 403, 'Markup author required');
  checkVersion(body.version, row);
  const at = now();
  let { instruction, shape } = row;
  if (!remove) {
    const original = await revision(db, row.revision_id, actor);
    const updated = markupContent(body, original.pages);
    if (updated.shape.kind === 'image') {
      const previous = JSON.parse(row.shape);
      require(previous.kind === 'image' && previous.image && body.image === undefined, 400, 'Place a new image separately');
      updated.shape.image = previous.image;
    }
    shape = JSON.stringify(updated.shape);
    instruction = updated.instruction;
  }
  const change = await db.prepare(`UPDATE shared_markups SET instruction=?,shape=?,deleted_at=?,changed=?,version=version+1
    WHERE id=? AND author=? AND version=? AND deleted_at IS NULL RETURNING id`)
    .bind(instruction, shape, remove ? at : null, at, id, actor.id, row.version).first();
  require(change?.id === id, 409, 'Stale markup version');
  return sharedMarkup(await markupQuery(db, row.document_id, [id]).first());
}

export async function assign(db, doc, actor, body, bucket) {
  const drawing = await member(db, doc, actor);
  const reviewer = drawing.owner;
  const { instruction, priority, due, shape } = markup(body);
  require(typeof body.assignee === 'string' && typeof body.revision === 'string', 400, 'Assignee and revision required');
  require(body.assignee !== actor.id && body.assignee !== reviewer, 400, 'Choose someone other than yourself or the drawing reviewer');
  const statements = [];
  if (actor.projects) {
    const assignee = erpProjectPeople(actor, drawing.erp_project).find(person => person.id === body.assignee);
    require(assignee, 400, 'Choose an active employee on this ERP project');
    if ((actor.id === reviewer && actor.role === 'reviewer') || assignee.management === true) {
      statements.push(syncEmployee(db, assignee), db.prepare(`INSERT INTO members(doc,actor) VALUES(?,?)
        ON CONFLICT(doc,actor) DO NOTHING`).bind(doc, assignee.id));
    } else {
      const shared = await db.prepare('SELECT 1 FROM members WHERE doc=? AND actor=?').bind(doc, assignee.id).first();
      require(shared, 400, 'Choose someone who already has access to this drawing');
    }
  } else {
    const employee = await db.prepare(`SELECT 1 FROM members m JOIN accounts a ON a.id=m.actor
      WHERE m.doc=? AND a.id=? AND a.role='employee' AND a.expires>?`).bind(doc, body.assignee, unixNow()).first();
    require(employee, 400, 'Choose an active employee on this drawing');
  }
  const original = await revision(db, body.revision, actor);
  require(original.doc === doc && Number.isInteger(body.page) && body.page >= 1 && body.page <= original.pages, 400, 'Invalid revision or page');
  require((shape.page ?? body.page) === body.page, 400, 'Invalid primary sheet');
  require(taskShapes(shape).every(s => (s.page ?? body.page) <= original.pages &&
    (s.kind !== 'region' || s.sheet <= original.pages)), 400, 'Choose an existing sheet');
  const id = newId();
  let image;
  if (shape.kind === 'image') {
    image = readMarkupImage(body.image);
    require(shape.points[0].x !== shape.points[1].x && shape.points[0].y !== shape.points[1].y, 400, 'Select an image area');
    shape.image = newId();
  }
  const event = { issue_id: id, version: 0, actor: actor.id, after: 'open', recipient: body.assignee, at: now() };
  const layer = body.layer_id ?? 'base';
  require(typeof layer === 'string' && (layer === 'base' || idPattern.test(layer)), 400, 'Invalid markup layer');
  statements.push(db.prepare(`INSERT INTO issues(id,document_id,revision_id,page,instruction,shape,assignee,reviewer,priority,due,status,version,event,layer_id)
    VALUES(?,?,?,?,?,?,?,?,?,?,'open',0,?,?)`).bind(id, doc, body.revision, body.page, instruction, JSON.stringify(shape), body.assignee, reviewer, priority, due, JSON.stringify(event), layer));
  if (image) {
    const key = `attachments/${shape.image}`;
    statements.push(db.prepare('INSERT INTO attachments VALUES(?,?,?,?,?,?)')
      .bind(shape.image, id, actor.id, 'Markup image.jpg', key, now()));
    await publishFile(db, bucket, { key, author: actor.id, data: image, type: 'image/jpeg', statements });
  } else await db.batch(statements);
  return getIssue(db, id, actor);
}

function checkVersion(value, row) {
  require(Number.isSafeInteger(value) && value >= 0, 400, 'Invalid issue version');
  require(value === row.version, 409, 'Stale issue version');
}

export async function edit(db, id, actor, body) {
  const row = await issueRow(db, id, actor);
  const reviewer = row.reviewer === actor.id && actor.role === 'reviewer';
  const assignee = row.assignee === actor.id && canWorkOnCorrection(actor);
  require(reviewer || assignee, 403, 'Assigned reviewer or assignee required');
  checkVersion(body.version, row);
  require(reviewer ? row.status === 'open' : ['open', 'in_progress', 'revision_requested'].includes(row.status),
    400, 'This correction cannot be edited in its current status');
  const updated = markup(assignee ? { ...body, priority: row.priority, due: row.due } : body);
  const previous = JSON.parse(row.shape);
  require(!previous.additional?.length || updated.shape.additional, 400, 'Refresh Review to edit all task markups');
  require(!previous.page || updated.shape.page, 400, 'Refresh Review to edit all task sheets');
  const parts = taskShapes(updated.shape);
  if (parts.some(s => s.page || s.kind === 'region')) {
    const original = await revision(db, row.revision_id, actor);
    require(parts.every(s => (s.page ?? row.page) <= original.pages &&
      (s.kind !== 'region' || s.sheet <= original.pages)), 400, 'Choose an existing sheet');
  }
  if (updated.shape.kind === 'image') {
    require(previous.kind === 'image' && idPattern.test(previous.image ?? ''), 400, 'Place a new image as a new correction');
    updated.shape.image = previous.image;
  }
  return saveMarkupEdit(db, row, actor, previous, updated, reviewer ? row.assignee : row.reviewer);
}

// A drawing member can create an assignment while the owner stays its reviewer.
// Use the immutable creation event, never the last editor or a client-supplied author.
async function canWithdrawMarkup(db, row, actor) {
  if (row.reviewer === actor.id && actor.role === 'reviewer') return true;
  if (row.status !== 'open') return false;
  const event = await db.prepare("SELECT json_extract(body,'$.actor') AS creator FROM issue_events WHERE issue=? AND version=0")
    .bind(row.id).first();
  return event?.creator === actor.id;
}

export async function removeTaskMark(db, id, actor, body) {
  const row = await issueRow(db, id, actor);
  require(await canWithdrawMarkup(db, row, actor), 403, 'Task creator or reviewer required');
  checkVersion(body.version, row);
  require(row.status === 'open', 409, 'This task has already started');
  const previous = JSON.parse(row.shape);
  const parts = taskShapes(previous);
  const index = body.index;
  require(parts.length > 1 && Number.isSafeInteger(index) && index >= 0 && index < parts.length,
    400, 'Select one of at least two markups');
  require(!parts[index].locked, 409, 'Unlock this markup before removing it');
  parts.splice(index, 1);
  // Resolve inherited sheet numbers before a different sheet becomes primary.
  const [first, ...additional] = parts.map(s => ({ ...s, page: s.page ?? row.page }));
  const updated = { instruction: row.instruction, priority: row.priority, due: row.due, shape: { ...first, additional } };
  return saveMarkupEdit(db, row, actor, previous, updated, row.assignee);
}

async function saveMarkupEdit(db, row, actor, previous, updated, recipient) {
  const id = row.id;
  const event = { issue_id: id, version: row.version + 1, actor: actor.id, before: row.status, after: row.status,
    recipient, kind: 'markup_edited', at: now(),
    previous: { instruction: row.instruction, shape: previous, priority: row.priority, due: row.due }, updated };
  const change = await db.prepare(`UPDATE issues SET page=?,instruction=?,shape=?,priority=?,due=?,version=version+1,event=?
    WHERE id=? AND version=? AND deleted_at IS NULL RETURNING id`)
    .bind(updated.shape.page ?? row.page, updated.instruction, JSON.stringify(updated.shape), updated.priority, updated.due, JSON.stringify(event), id, row.version).first();
  require(change, 409, 'Stale issue version');
  return getIssue(db, id, actor);
}

// The desktop receives a projection, never a session cookie or an issue history.
export async function revitCorrections(db, actor, after = '') {
  require(!after || idPattern.test(after), 400, 'Invalid cursor');
  const { results } = await db.prepare(`SELECT i.id,i.version,i.page,i.status,n.correction_number,
    substr(d.title,1,120) AS title,substr(i.instruction,1,300) AS instruction,
    i.assignee=? AS mine,i.revit_target,
    i.revit_target IS NULL AND EXISTS(SELECT 1 FROM issue_events e WHERE e.issue=i.id
      AND json_extract(e.body,'$.kind')='revit_unlinked') AS unlinked
    FROM members m JOIN active_documents d ON d.id=m.doc ${projectJoin}
    JOIN issues i ON i.document_id=d.id JOIN correction_numbers n ON n.issue=i.id
    WHERE m.actor=? AND ${projectScope} AND i.deleted_at IS NULL AND i.id>?
      AND (i.revit_target IS NOT NULL OR (i.assignee=? AND i.status<>'approved'))
    ORDER BY i.id LIMIT 201`).bind(actor.id,actor.id,...projectArgs(actor),after,actor.id).all();
  return { actor:actor.id, next:results.length>200 ? results[199].id : null,
    items:results.slice(0,200).map(({revit_target,...row})=>({...row,revit:JSON.parse(revit_target)})) };
}

const revitUniqueId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}-(?:[a-f0-9]{8}|[a-f0-9]{16})$/;
export async function setRevitTarget(db, id, actor, { version, target }) {
  const row = await issueRow(db, id, actor);
  require((row.reviewer === actor.id && actor.role === 'reviewer') ||
    (row.assignee === actor.id && canWorkOnCorrection(actor)), 403, 'Reviewer or assignee required');
  checkVersion(version, row);
  require(row.status !== 'approved', 409, 'This correction is approved');
  let next = null;
  if (target !== null) {
    require(target && Object.keys(target).length === 3 && typeof target.model === 'string' &&
      /^[a-f0-9]{64}$/.test(target.model) && typeof target.view === 'string' && revitUniqueId.test(target.view) &&
      typeof target.element === 'string' && revitUniqueId.test(target.element) && target.view !== target.element,
      400, 'Invalid Revit selection');
    next = { model: target.model, view: target.view, element: target.element };
  }
  const previous = row.revit_target ? JSON.parse(row.revit_target) : null;
  if (JSON.stringify(previous) === JSON.stringify(next)) return getIssue(db, id, actor);
  const event = { issue_id:id, version:version+1, actor:actor.id, recipient:actor.id, before:row.status,
    after:row.status, kind:next ? 'revit_linked' : 'revit_unlinked', previous, updated:next, at:now() };
  const change = await db.prepare(`UPDATE issues SET revit_target=?,version=version+1,event=?
    WHERE id=? AND version=? AND deleted_at IS NULL RETURNING id`)
    .bind(next && JSON.stringify(next), JSON.stringify(event), id, version).first();
  require(change?.id === id, 409, 'Stale issue version');
  return getIssue(db, id, actor);
}

export async function deleteMarkup(db, id, actor, body) {
  const row = await issueRow(db, id, actor);
  require(await canWithdrawMarkup(db, row, actor), 403, 'Task creator or reviewer required');
  checkVersion(body.version, row);
  const deletedAt = now(), version = row.version + 1;
  const event = { issue_id: id, version, actor: actor.id, before: row.status, after: row.status,
    recipient: actor.id, kind: 'markup_deleted', at: deletedAt };
  const change = await db.prepare(`UPDATE issues SET deleted_at=?,version=?,event=?
    WHERE id=? AND version=? AND deleted_at IS NULL`).bind(deletedAt, version, JSON.stringify(event), id, row.version).run();
  require(change.meta.changes === 1, 409, 'Stale issue version');
  return { id, document_id: row.document_id, version, deleted_at: deletedAt };
}

const transitions = new Map([
  ['open:in_progress', 'assignee'], ['revision_requested:in_progress', 'assignee'],
  ['in_progress:pending_approval', 'assignee'], ['open:pending_approval', 'assignee'],
  ['revision_requested:pending_approval', 'assignee'], ['pending_approval:approved', 'reviewer'],
  ['pending_approval:revision_requested', 'reviewer']
]);

export async function transition(db, id, actor, body) {
  const row = await issueRow(db, id, actor);
  checkVersion(body.version, row);
  require(typeof body.target === 'string', 400, 'Invalid transition');
  const responsible = transitions.get(`${row.status}:${body.target}`);
  require(responsible, 400, 'Invalid transition');
  const eligible = responsible === 'reviewer' ? actor.role === 'reviewer' : canWorkOnCorrection(actor);
  require(row[responsible] === actor.id && eligible, 403, 'Actor cannot perform transition');
  let corrected = row.evidence_revision;
  let attachment = row.evidence_attachment;
  let reason = null, note = null;
  if (body.target === 'pending_approval') {
    if (body.note != null) note = nonempty(body.note, 4000, 'completion note');
    require(row.status === 'in_progress' || note, 400, 'Describe what you changed before marking it done');
    corrected = body.evidence ?? null;
    attachment = body.attachment ?? null;
    const validId = value => typeof value === 'string' && idPattern.test(value);
    require((validId(corrected) && attachment === null) || (validId(attachment) && corrected === null) ||
      (note && corrected === null && attachment === null), 400, 'Provide a completion note, corrected PDF or supporting attachment');
    if (corrected) {
      const { results } = await db.prepare(`SELECT r.id,r.doc,r.author,r.sha256,u.content_etag FROM revisions r
        LEFT JOIN pdf_uploads u ON u.revision_id=r.id WHERE r.id IN (?,?,?)`)
        .bind(corrected, row.revision_id, row.evidence_revision).all();
      const uploaded = results.find(r => r.id === corrected);
      require(uploaded && uploaded.doc === row.document_id && uploaded.author === actor.id && corrected !== row.revision_id && corrected !== row.evidence_revision,
        400, 'Use a new corrected revision uploaded by the assignee');
      require(!results.some(r => r.id !== corrected && (uploaded.sha256 ? r.sha256 === uploaded.sha256 : uploaded.content_etag && r.content_etag === uploaded.content_etag)),
        400, 'Corrected PDF is identical to an earlier submission');
    } else if (attachment) {
      const uploaded = await db.prepare('SELECT 1 FROM visible_attachments WHERE id=? AND issue=? AND actor=?').bind(attachment, id, actor.id).first();
      require(uploaded && attachment !== row.evidence_attachment, 400, 'Use new supporting evidence uploaded by the assignee');
    }
  } else if (body.target === 'revision_requested') {
    reason = nonempty(body.reason, 4000, 'rejection reason');
  }
  const event = { issue_id: id, version: row.version + 1, actor: actor.id, before: row.status, after: body.target,
    recipient: responsible === 'reviewer' ? row.assignee : row.reviewer, evidence_revision: corrected, evidence_attachment: attachment, reason, ...(note ? { note } : {}), at: now() };
  const change = await db.prepare(`UPDATE issues SET status=?,version=version+1,evidence_revision=?,evidence_attachment=?,rejection_reason=?,event=?
    WHERE id=? AND version=? AND (? IS NULL OR EXISTS(SELECT 1 FROM visible_attachments WHERE id=? AND issue=issues.id))
    RETURNING id`).bind(body.target, corrected, attachment, reason, JSON.stringify(event), id, row.version, attachment, attachment).first();
  require(change, 409, 'Stale issue version or unavailable evidence');
  return getIssue(db, id, actor);
}

export async function mentionable(db, doc, actor) {
  const drawing = await member(db, doc, actor);
  const { results } = await db.prepare(`SELECT a.id,a.name FROM members m JOIN accounts a ON a.id=m.actor
    WHERE m.doc=? AND m.actor<>? AND (a.expires>? OR ?=1) ORDER BY a.name,a.id`)
    .bind(doc, actor.id, unixNow(), Number(!!actor.projects)).all();
  if (!actor.projects) return results;
  const members = new Set(results.map(person => person.id));
  return erpProjectPeople(actor, drawing.erp_project).filter(person => members.has(person.id))
    .map(({id, name}) => ({id, name}));
}

async function mentionGroups(db, issue, actor, text, mentions = []) {
  require(Array.isArray(mentions) && mentions.length <= 20, 400, 'Invalid mentions');
  const groups = new Map();
  if (mentions.length) {
    const people = new Map((await mentionable(db, issue.document_id, actor)).map(p => [p.id, p.name.trim()]));
    let previous = 0;
    for (const ref of mentions) {
      const name = people.get(ref?.id), start = ref?.start;
      require(name && Number.isSafeInteger(start) && start >= previous && start < text.length,
        400, 'Choose a current drawing member');
      const end = start + 1 + name.length;
      require(text.slice(start, end).toLowerCase() === '@' + name.toLowerCase() &&
        !/[\p{L}\p{N}\p{M}_@]$/u.test(text.slice(0, start)) &&
        !/^[\p{L}\p{N}\p{M}_-]/u.test(text.slice(end)), 400, 'Check the mentioned name');
      previous = end;
      if (!groups.has(ref.id)) groups.set(ref.id, []);
      groups.get(ref.id).push({ id: ref.id, start, end });
    }
  }
  return groups;
}

export async function comment(db, id, actor, body, screenshotBucket = null) {
  const issue = await issueRow(db, id, actor);
  const image = screenshotBucket ? readJPEG(body.screenshot, 512 * 1024, 1600) : null;
  const text = image && (body.text === '' || body.text === undefined) ? '' : nonempty(body.text, 4000, 'comment');
  const commentId = newId(), created = now();
  const statements = [db.prepare('INSERT INTO comments VALUES(?,?,?,?,?)').bind(commentId, id, actor.id, text, created)];
  for (const [recipient, ranges] of await mentionGroups(db, issue, actor, text, body.mentions)) {
    statements.push(db.prepare('INSERT INTO comment_mentions(comment,recipient,ranges) VALUES(?,?,?)')
      .bind(commentId, recipient, JSON.stringify(ranges)));
  }
  if (image) {
    // The server allocates a single key for the reply and its one private image.
    const key = 'attachments/' + commentId;
    statements.push(db.prepare('INSERT INTO attachments VALUES(?,?,?,?,?,?)')
      .bind(commentId, id, actor.id, 'Screenshot.jpg', key, created));
    await publishFile(db, screenshotBucket, { key, author: actor.id, data: image, type: 'image/jpeg', statements });
  } else await db.batch(statements);
  return getIssue(db, id, actor);
}

export async function changeComment(db, id, commentId, actor, body, remove) {
  const issue = await issueRow(db, id, actor);
  const row = await db.prepare(`SELECT c.actor,c.version,EXISTS(SELECT 1 FROM attachments a
    WHERE a.id=c.id AND a.issue=c.issue AND a.actor=c.actor) AS screenshot
    FROM visible_comments c WHERE c.id=? AND c.issue=?`).bind(commentId, id).first();
  require(row, 404, 'Comment not found');
  require(row.actor === actor.id, 403, 'Comment author required');
  require(Number.isSafeInteger(body.version) && body.version >= 0, 400, 'Invalid comment version');
  require(row.version === body.version, 409, 'Stale comment version');
  const text = remove ? null : row.screenshot && body.text === '' ? '' : nonempty(body.text, 4000, 'comment');
  const groups = remove ? {} : Object.fromEntries(await mentionGroups(db, issue, actor, text, body.mentions));
  // Recheck ownership, access and version in the same write as the audit, inbox and journal.
  const saved = await db.prepare(`INSERT INTO comment_changes
      (comment,version,actor,changed_at,previous_text,previous_mentions,text,mentions)
    SELECT c.id,c.version+1,c.actor,?,c.text,
      (SELECT json_group_object(recipient,json(ranges)) FROM comment_mentions WHERE comment=c.id),?,?
    FROM visible_comments c JOIN issues i ON i.id=c.issue
    JOIN members m ON m.doc=i.document_id AND m.actor=c.actor JOIN active_documents d ON d.id=m.doc ${projectJoin}
    WHERE c.id=? AND c.issue=? AND c.actor=? AND c.version=? AND i.deleted_at IS NULL AND ${projectScope}
    RETURNING comment`).bind(now(), text, JSON.stringify(groups), commentId, id, actor.id, body.version, ...projectArgs(actor)).first();
  require(saved, 409, 'Comment changed or unavailable');
  return getIssue(db, id, actor);
}

export async function attach(db, bucket, request, id, actor, filename) {
  const issue = await issueRow(db, id, actor);
  const name = nonempty(filename, 240, 'filename');
  require(!/[\u0000-\u001f\u007f/\\]/.test(name), 400, 'Invalid filename');
  const attachment = newId();
  const key = `attachments/${attachment}`;
  const data = await readBytes(request, attachmentLimit, true);
  const statement = db.prepare('INSERT INTO attachments VALUES(?,?,?,?,?,?)').bind(attachment, id, actor.id, name, key, now());
  await publishFile(db, bucket, { key, author: actor.id, data, type: 'application/octet-stream', statements: [statement] });
  return { id: attachment, name, document_id: issue.document_id };
}

export async function downloadAttachment(db, bucket, request, issue, id, actor) {
  const item = await issueRow(db, issue, actor);
  const row = await db.prepare(`SELECT t.name,t.asset,a.bytes,
    EXISTS(SELECT 1 FROM comments c WHERE c.id=t.id AND c.issue=t.issue AND c.actor=t.actor) AS screenshot
    FROM visible_attachments t JOIN assets a ON a.key=t.asset AND a.ready=1 WHERE t.id=? AND t.issue=?`).bind(id, issue).first();
  require(row, 404, 'Attachment not found');
  const inline = (row.screenshot || JSON.parse(item.shape).image === id) && new URL(request.url).searchParams.has('inline');
  return downloadFile(bucket, row, request, inline ? 'image/jpeg' : 'application/octet-stream', row.name, inline);
}

// Keep geometry and attachment data out of inbox and work-list responses.
const extraPages = `(SELECT json_group_array(json_extract(value,'$.page'))
  FROM json_each(i.shape,'$.additional')) AS extra_pages`;
function withSheetCounts({ extra_pages, ...row }) {
  const pages = JSON.parse(extra_pages);
  if (pages.length) {
    const counts = { [row.page]: 1 };
    for (const page of pages) counts[page ?? row.page] = (counts[page ?? row.page] ?? 0) + 1;
    row.sheet_counts = counts;
  }
  return row;
}
export async function notifications(db, actor, details) {
  const correctionFields = details ? ',i.instruction,i.page,d.title,n.correction_number,' + extraPages : '';
  const { results } = await db.prepare(`SELECT e.issue,e.version,e.body,e.seen${correctionFields}
    FROM (
      SELECT issue,version,body,seen,recipient,rowid AS seq FROM issue_events WHERE recipient=?
      UNION ALL
      SELECT c.issue,'mention:'||c.id,json_object('kind','mention','actor',c.actor,'issue_id',c.issue,
        'comment_id',c.id,'at',c.created${details ? ",'message',c.text" : ''}),t.seen,t.recipient,t.rowid
      FROM comment_mentions t JOIN comments c ON c.id=t.comment WHERE t.recipient=?
    ) e JOIN issues i ON i.id=e.issue
    ${details ? 'JOIN correction_numbers n ON n.issue=i.id' : ''}
    JOIN active_documents d ON d.id=i.document_id ${projectJoin} JOIN members m ON m.doc=i.document_id AND m.actor=e.recipient
    WHERE e.recipient=? AND i.deleted_at IS NULL AND ${projectScope}
      AND COALESCE(json_extract(e.body,'$.kind'),'') NOT IN ('revit_linked','revit_unlinked')
    ORDER BY json_extract(e.body,'$.at') DESC,e.seq DESC LIMIT 100`)
    .bind(actor.id, actor.id, actor.id, ...projectArgs(actor)).all();
  return results.map(row => ({ ...JSON.parse(row.body), key: `${row.issue}:${row.version}`, seen: Boolean(row.seen),
    ...(details ? withSheetCounts({ instruction: row.instruction, page: row.page, extra_pages: row.extra_pages,
      title: row.title, correction_number: row.correction_number }) : {}) }));
}

export async function readNotification(db, actor, key) {
  const mention = /^([a-f0-9]{32}):mention:([a-f0-9]{32})$/.exec(key);
  if (mention) {
    await issueRow(db, mention[1], actor);
    const updated = await db.prepare(`UPDATE comment_mentions SET seen=1 WHERE recipient=? AND comment=?
      AND EXISTS(SELECT 1 FROM comments WHERE id=? AND issue=?) RETURNING comment`)
      .bind(actor.id, mention[2], mention[2], mention[1]).first();
    require(updated, 404, 'Notification not found');
    return { ok: true };
  }
  const match = /^([a-f0-9]{32}):(\d{1,10})$/.exec(key);
  require(match, 404, 'Notification not found');
  await issueRow(db, match[1], actor);
  const result = await db.prepare('UPDATE issue_events SET seen=1 WHERE issue=? AND version=? AND recipient=?')
    .bind(match[1], Number(match[2]), actor.id).run();
  require(result.meta.changes === 1, 404, 'Notification not found');
  return { ok: true };
}

export async function myWork(db, actor) {
  const { results } = await db.prepare(`SELECT i.id,i.document_id,i.revision_id,i.page,i.instruction,i.status,i.assignee,i.reviewer,i.version,i.priority,i.due,n.correction_number,d.title,p.erp_project,${extraPages}
    FROM issues i JOIN active_documents d ON d.id=i.document_id ${projectJoin} JOIN members m ON m.doc=d.id AND m.actor=?
    JOIN correction_numbers n ON n.issue=i.id
    WHERE i.deleted_at IS NULL AND ((i.assignee=? AND ?=1 AND i.status IN ('open','in_progress','revision_requested'))
      OR (i.reviewer=? AND ?=1 AND i.status='pending_approval')) AND ${projectScope}
    ORDER BY CASE i.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, i.due IS NULL,i.due,i.id`)
    .bind(actor.id, actor.id, Number(canWorkOnCorrection(actor)), actor.id, Number(actor.role === 'reviewer'), ...projectArgs(actor)).all();
  return results.map(withSheetCounts);
}

// Only the trusted ERP binding supplies this identity and its current project scope.
export async function erpTasks(db, id, role, projects) {
  const valid = value => typeof value === 'string' && /^mgl:[1-9][0-9]{0,14}$/.test(value);
  require(valid(id) && ['employee', 'reviewer'].includes(role) &&
    Array.isArray(projects) && projects.every(valid), 403, 'Invalid ERP scope');
  if (!projects.length) return [];
  const actor = { id, role, projects: Object.fromEntries(projects.map(key => [key, true])) };
  const rows = await myWork(db, actor);
  return rows.map(({ id, erp_project, title, page, instruction, status, priority, due }) =>
    ({ id, erp_project, title, page, instruction, status, priority, due }));
}

export async function myWorkHistory(db, actor) {
  const { results } = await db.prepare(`SELECT i.id,i.document_id,i.revision_id,i.page,i.instruction,i.status,i.assignee,
      i.reviewer,i.version,i.priority,i.due,d.title,n.correction_number,${extraPages}
    FROM issues i JOIN active_documents d ON d.id=i.document_id ${projectJoin} JOIN members m ON m.doc=d.id AND m.actor=?
    JOIN correction_numbers n ON n.issue=i.id
    WHERE i.deleted_at IS NULL AND i.assignee=? AND i.status IN ('pending_approval','approved') AND ${projectScope}
    ORDER BY json_extract(i.event,'$.at') DESC,i.id LIMIT 100`)
    .bind(actor.id, actor.id, ...projectArgs(actor)).all();
  return results.map(withSheetCounts);
}

export async function changes(db, doc, actor, value) {
  await member(db, doc, actor);
  const after = value === null ? null : Number(value);
  require(after === null || (/^\d+$/.test(value) && Number.isSafeInteger(after)), 400, 'Invalid cursor');
  const head = db.prepare('SELECT COALESCE(MAX(seq),0) AS seq FROM journal WHERE doc=?').bind(doc);
  if (after === null) return { type: 'snapshot', seq: await head.first('seq') };
  const changes = db.prepare(`SELECT j.seq,j.kind,COALESCE(c.issue,a.issue,j.ref) AS ref FROM journal j
    LEFT JOIN comments c ON j.kind='comment' AND c.id=j.ref
    LEFT JOIN attachments a ON j.kind='attachment' AND a.id=j.ref
    WHERE j.doc=? AND j.seq>? ORDER BY j.seq LIMIT 101`).bind(doc, after);
  const [cursor, events] = await db.batch([head, changes]);
  const seq = cursor.results[0].seq;
  if (after > seq || events.results.length > 100) return { type: 'snapshot', seq };
  return { type: 'changes', seq, events: events.results };
}
