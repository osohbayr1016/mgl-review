import { nonempty, require } from './http.mjs';

const projectScope = (actor, input) => actor.projects ? input.project : '';

export function recordBatchUpload(db, actor, input, doc) {
  return db.prepare(`INSERT INTO batch_document_uploads(owner,project_scope,upload_key,doc) VALUES(?,?,?,?)
    ON CONFLICT(doc) DO NOTHING`).bind(actor.id, projectScope(actor, input), input.entry, doc);
}

export async function publishedBatchUpload(db, actor, input, pages, bytes) {
  if (!input.entry) return null;
  const table = input.folder ? 'folder_documents' : 'batch_document_uploads';
  const scopeColumn = input.folder ? 'folder' : 'project_scope';
  const scope = input.folder ?? projectScope(actor, input);
  // A retry carries the file's first name, also after someone renames the PDF.
  const row = await db.prepare(`SELECT d.id AS document,r.id AS revision,r.pages,a.bytes,
      COALESCE((SELECT old_title FROM document_renames WHERE doc=d.id ORDER BY version LIMIT 1),d.title) AS title
    FROM ${table} u JOIN active_documents d ON d.id=u.doc
    JOIN revisions r ON r.doc=d.id JOIN assets a ON a.key=r.asset AND a.ready=1
    WHERE u.${scopeColumn}=? AND u.upload_key=? AND d.owner=? ORDER BY r.rowid LIMIT 1`)
    .bind(scope, input.entry, actor.id).first();
  if (!row) return null;
  require(row.pages === pages && row.bytes === bytes && row.title === nonempty(input.title, 240, 'drawing name'),
    409, 'Upload selection changed');
  return { document: row.document, revision: row.revision, pages: row.pages };
}
