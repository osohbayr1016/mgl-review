import { idPattern, now, require } from './http.mjs';
import { projectArgs, projectScope } from './folders.mjs';

// Use the same publication order as the workspace.
export const reviewSummary = `(SELECT json_object('total',r.pages,
    'clear',COALESCE(SUM(s.status='clear'),0),'issues',COALESCE(SUM(s.status='issues'),0),
    'reviewing',COALESCE(SUM(s.status='reviewing'),0))
  FROM current_sheet_reviews s WHERE s.revision=r.id) AS review_summary`;
export const latestRevision = `LEFT JOIN revisions r ON r.id=(
  SELECT v.id FROM revisions v JOIN assets a ON a.key=v.asset AND a.ready=1
  WHERE v.doc=d.id ORDER BY v.rowid DESC LIMIT 1)`;

function checkPage(revision, page) {
  require(Number.isInteger(page) && page >= 1 && page <= revision.pages, 400, 'Invalid sheet');
}

export async function sheetReviews(db, revision, query) {
  if (!query.has('page')) {
    return (await db.prepare('SELECT * FROM current_sheet_reviews WHERE revision=? ORDER BY page')
      .bind(revision.id).all()).results;
  }
  const page = Number(query.get('page')), before = Number(query.get('before') ?? Number.MAX_SAFE_INTEGER);
  checkPage(revision, page);
  require(Number.isSafeInteger(before) && before > 0, 400, 'Invalid history cursor');
  return (await db.prepare(`SELECT * FROM sheet_reviews WHERE revision=? AND page=? AND version<?
    ORDER BY version DESC LIMIT 50`).bind(revision.id, page, before).all()).results;
}

export async function reviewSheet(db, revision, actor, { page, version, status, note = '' }) {
  checkPage(revision, page);
  require(Number.isSafeInteger(version) && version >= 0 && ['reviewing','issues','clear'].includes(status),
    400, 'Invalid review');
  require(typeof note === 'string' && note.length <= 1000 && !note.includes('\0'), 400, 'Invalid review note');
  note = note.trim();
  const start = status === 'reviewing';
  // Compare and append in one write. Explicit takeovers supersede the old reviewer,
  // whose in-flight finish will then have a stale version.
  const gate = start ? "(s.status IS NOT 'reviewing' OR s.actor<>?)" : "(s.status='reviewing' AND s.actor=?)";
  const saved = await db.prepare(`INSERT INTO sheet_reviews(revision,page,version,status,actor,name,changed,note)
    SELECT r.id,?,?,?,?,?,?,? FROM revisions r JOIN active_documents d ON d.id=r.doc
    JOIN members m ON m.doc=d.id LEFT JOIN document_projects p ON p.doc=d.id
    LEFT JOIN current_sheet_reviews s ON s.revision=r.id AND s.page=?
    WHERE r.id=? AND m.actor=? AND ${projectScope('p.erp_project')} AND COALESCE(s.version,0)=? AND ${gate}
    RETURNING *`).bind(page,version+1,status,actor.id,actor.name,now(),note,page,revision.id,actor.id,
      ...projectArgs(actor),version,actor.id).first();
  require(saved, 409, 'This review changed. Check the current reviewer and try again.');
  return saved;
}

export async function reviewers(db, actor, revision) {
  require(revision === null || idPattern.test(revision), 400, 'Invalid revision');
  // Rank by distinct completed sheets. The latest verdict per reviewer determines
  // the breakdown, even if a colleague has since picked the sheet up.
  const rows = await db.prepare(`WITH ranked AS (
    SELECT s.*,ROW_NUMBER() OVER(PARTITION BY s.revision,s.page,s.actor ORDER BY s.version DESC) AS attempt
    FROM members m JOIN active_documents d ON d.id=m.doc LEFT JOIN document_projects p ON p.doc=d.id
    JOIN revisions r ON r.doc=d.id JOIN sheet_reviews s ON s.revision=r.id
    WHERE m.actor=? AND ${projectScope('p.erp_project')} AND s.status<>'reviewing' ${revision ? 'AND r.id=?' : ''}
  ) SELECT actor,name,COUNT(*) AS completed,SUM(status='clear') AS clear,SUM(status='issues') AS issues,
    MAX(changed) AS last_review FROM ranked WHERE attempt=1 GROUP BY actor
    ORDER BY completed DESC,clear DESC,name,actor`)
    .bind(actor.id,...projectArgs(actor),...(revision ? [revision] : [])).all();
  return rows.results;
}
