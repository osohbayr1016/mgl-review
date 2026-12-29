import { idPattern, nonempty, now, require } from './http.mjs';

export const projectScope = field => `((? IS NULL AND ${field} IS NULL) OR ${field} IN (SELECT value FROM json_each(?)))`;
export const projectArgs = actor => {
  const allowed = actor.projects ? JSON.stringify(Object.keys(actor.projects)) : null;
  return [allowed, allowed];
};

const folderScope = `${projectScope('f.erp_project')} AND (f.owner=? OR EXISTS (
  SELECT 1 FROM catalog_locations fd JOIN active_documents d ON d.id=fd.doc JOIN members m ON m.doc=fd.doc AND m.actor=?
  LEFT JOIN document_projects p ON p.doc=fd.doc
  WHERE fd.folder=f.id AND p.erp_project IS f.erp_project
))`;
const folderArgs = actor => [...projectArgs(actor), actor.id, actor.id];

// Uploads, moves and renames only increase the version. Existing folders start with zero renames.
const folderVersion = `((SELECT COALESCE(MAX(fd.rowid),0) FROM folder_documents fd WHERE fd.folder=f.id)
  + (SELECT COALESCE(MAX(seq),0) FROM catalog_moves WHERE source=f.id)
  + (SELECT COALESCE(MAX(seq),0) FROM catalog_moves WHERE destination=f.id)
  + (SELECT COUNT(*) FROM folder_renames WHERE folder=f.id))`;
export const documentVersion = `((SELECT COALESCE(MAX(seq),0) FROM journal WHERE doc=d.id)
  + (SELECT COALESCE(MAX(seq),0) FROM catalog_moves WHERE doc=d.id)
  + (SELECT COUNT(*) FROM document_renames WHERE doc=d.id))`;
export const ownerName = record => `(SELECT name FROM accounts WHERE id=${record}) AS owner_name`;
// The browser adds the newest PDF it can see in the folder.
const folderChanged = `MAX(f.created,
  COALESCE((SELECT MAX(renamed_at) FROM folder_renames WHERE folder=f.id),''),
  COALESCE((SELECT MAX(moved_at) FROM catalog_moves WHERE source=f.id),''),
  COALESCE((SELECT MAX(moved_at) FROM catalog_moves WHERE destination=f.id),'')) AS modified`;

export async function folders(db, actor) {
  const { results } = await db.prepare(`SELECT f.id,f.title,f.erp_project,f.owner,${ownerName('f.owner')},f.created,${folderChanged},
    ${folderVersion} AS version FROM active_folders f
    WHERE ${folderScope} ORDER BY f.title,f.id`).bind(...folderArgs(actor)).all();
  return results;
}

export async function createFolder(db, actor, { id, title: value, project }) {
  require(actor.role === 'reviewer', 403, 'Reviewer required');
  require(typeof id === 'string' && idPattern.test(id), 400, 'Invalid folder identifier');
  const title = nonempty(value, 160, 'folder name');
  if (actor.projects) require(typeof project === 'string' && Object.hasOwn(actor.projects, project), 403, 'Choose a permitted ERP project');
  const erpProject = actor.projects ? project : null;
  await db.prepare(`INSERT INTO review_folders(id,title,owner,erp_project,created) VALUES(?,?,?,?,?)
    ON CONFLICT(id) DO NOTHING`).bind(id, title, actor.id, erpProject, now()).run();
  const folder = await db.prepare(`SELECT id,title,owner,erp_project FROM active_folders
    WHERE id=? AND owner=? AND title=? AND erp_project IS ?`).bind(id, actor.id, title, erpProject).first();
  require(folder, 409, 'Folder selection changed');
  return folder;
}

export async function permitFolderUpload(db, actor, input) {
  require(idPattern.test(input.folder ?? '') && idPattern.test(input.entry ?? ''), 400, 'Invalid folder upload');
  const folder = await db.prepare(`SELECT f.erp_project FROM active_folders f
    WHERE f.id=? AND f.owner=? AND ${projectScope('f.erp_project')}`)
    .bind(input.folder, actor.id, ...projectArgs(actor)).first();
  require(folder, 404, 'Folder not found');
  require(folder.erp_project === (actor.projects ? input.project : null), 400, 'Use the ERP project linked to the folder');
}

export async function moveDocuments(db, actor, { folder, documents }) {
  require(actor.role === 'reviewer', 403, 'Reviewer required');
  const validId = id => typeof id === 'string' && idPattern.test(id);
  require(folder === null || validId(folder), 400, 'Invalid destination');
  require(Array.isArray(documents) && documents.length > 0 && documents.length <= 100 &&
    documents.every(item => validId(item?.id) && Number.isSafeInteger(item.version) && item.version >= 0 &&
      (item.from === null || validId(item.from)) && item.from !== folder) &&
    new Set(documents.map(item => item.id)).size === documents.length, 400, 'Invalid PDF selection');

  // Check the complete selection in the write statement. A stale or unauthorized
  // item prevents the whole move, including when a folder was just deleted.
  const moved = await db.prepare(`WITH eligible AS MATERIALIZED (
      SELECT d.id,loc.folder AS source,json_extract(item.value,'$.version') AS expected
      FROM json_each(?) item
      JOIN active_documents d ON d.id=json_extract(item.value,'$.id')
      JOIN members m ON m.doc=d.id AND m.actor=?
      JOIN catalog_locations loc ON loc.doc=d.id
      LEFT JOIN document_projects p ON p.doc=d.id
      LEFT JOIN active_folders target ON target.id=? AND target.owner=m.actor AND target.erp_project IS p.erp_project
      WHERE ${projectScope('p.erp_project')} AND (? IS NULL OR target.id IS NOT NULL)
        AND loc.folder IS json_extract(item.value,'$.from') AND (loc.folder IS NULL OR loc.folder_owner=m.actor)
        AND ${documentVersion}=json_extract(item.value,'$.version')
    )
    INSERT INTO catalog_moves(doc,source,destination,actor,moved_at,version)
    SELECT id,source,?,?,?,expected FROM eligible WHERE (SELECT COUNT(*) FROM eligible)=?
    RETURNING doc`).bind(JSON.stringify(documents), actor.id, folder, ...projectArgs(actor), folder,
      folder, actor.id, now(), documents.length).all();
  require(moved.results.length === documents.length, 409, 'PDF or folder changed or unavailable. Refresh the list.');
}

function requireFolderEdit(actor, version) {
  require(actor.role === 'reviewer', 403, 'Reviewer required');
  require(Number.isSafeInteger(version) && version >= 0, 400, 'Invalid folder version');
}

export async function renameFolder(db, id, actor, { version, title: value }) {
  requireFolderEdit(actor, version);
  const title = nonempty(value, 160, 'folder name');
  const result = await db.prepare(`INSERT INTO folder_renames(folder,version,old_title,title,actor,renamed_at)
    SELECT f.id,?,f.title,?,f.owner,? FROM active_folders f
    WHERE f.id=? AND f.owner=? AND ${projectScope('f.erp_project')} AND ${folderVersion}=? AND f.title<>?
    RETURNING folder AS id,title,version+1 AS version`)
    .bind(version, title, now(), id, actor.id, ...projectArgs(actor), version, title).first();
  require(result, 409, 'Folder changed or unavailable. Refresh the list.');
  return result;
}

// Only the person who added the PDF can rename it. Revisions and upload receipts keep their identity.
export async function renameDocument(db, id, actor, { version, title: value }) {
  require(actor.role === 'reviewer', 403, 'Reviewer required');
  require(Number.isSafeInteger(version) && version >= 0, 400, 'Invalid drawing version');
  const title = nonempty(value, 240, 'drawing name');
  const result = await db.prepare(`INSERT INTO document_renames(doc,version,old_title,title,actor,renamed_at)
    SELECT d.id,?,d.title,?,d.owner,? FROM members m JOIN active_documents d ON d.id=m.doc
    LEFT JOIN document_projects p ON p.doc=d.id
    WHERE d.id=? AND m.actor=? AND d.owner=m.actor AND ${projectScope('p.erp_project')} AND ${documentVersion}=? AND d.title<>?
    RETURNING doc AS id,title,version+1 AS version`)
    .bind(version, title, now(), id, actor.id, ...projectArgs(actor), version, title).first();
  require(result, 409, 'PDF changed or unavailable. Refresh the list.');
  return result;
}

export async function deleteFolder(db, id, actor, { version }) {
  requireFolderEdit(actor, version);
  const result = await db.prepare(`INSERT INTO deleted_folders(folder,actor,deleted_at,version)
    SELECT f.id,f.owner,?,? FROM active_folders f
    WHERE f.id=? AND f.owner=? AND ${projectScope('f.erp_project')} AND ${folderVersion}=?`)
    .bind(now(), version, id, actor.id, ...projectArgs(actor), version).run();
  require(result.meta.changes === 1, 409, 'Folder changed or unavailable. Refresh the list.');
  return { folder: id };
}


