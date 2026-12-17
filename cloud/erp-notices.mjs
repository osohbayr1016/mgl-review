export async function deliverNotice(db, service, issue, version) {
  const now = Math.floor(Date.now() / 1000);
  const lease = await db.prepare(`UPDATE erp_notices SET attempts=attempts+1,next_attempt=?
    WHERE issue=? AND version=? AND next_attempt<=? AND outcome IS NULL AND created_at>?
    RETURNING attempts`).bind(now + 60, issue, version, now, now - 604800).first();
  if (!lease) return;
  try {
    const notice = await db.prepare(`SELECT p.erp_project AS project,e.recipient,i.page,
        json_extract(e.body,'$.after') AS status,
        EXISTS(SELECT 1 FROM members m WHERE m.doc=i.document_id AND m.actor=e.recipient) AS eligible
      FROM issue_events e JOIN issues i ON i.id=e.issue JOIN document_projects p ON p.doc=i.document_id
      JOIN active_documents d ON d.id=i.document_id
      WHERE e.issue=? AND e.version=? AND i.deleted_at IS NULL`).bind(issue, version).first();
    const outcome = notice?.eligible ? await service.deliverNotice({
      issue, version, recipient: notice.recipient, project: notice.project, page: notice.page, status: notice.status
    }) : 'skipped';
    if (outcome !== 'accepted' && outcome !== 'skipped') throw Error('Unexpected ERP delivery result');
    await db.prepare('UPDATE erp_notices SET outcome=? WHERE issue=? AND version=? AND attempts=?')
      .bind(outcome, issue, version, lease.attempts).run();
  } catch (error) {
    const delay = Math.min(3600, 30 * 2 ** Math.min(lease.attempts - 1, 7));
    await db.prepare('UPDATE erp_notices SET next_attempt=? WHERE issue=? AND version=? AND attempts=?')
      .bind(now + delay, issue, version, lease.attempts).run();
    throw error;
  }
}

export async function retryNotices(db, binding) {
  const now = Math.floor(Date.now() / 1000);
  const { results } = await db.prepare(`SELECT issue,version FROM erp_notices
    WHERE outcome IS NULL AND next_attempt<=? AND created_at>? ORDER BY next_attempt LIMIT 25`)
    .bind(now, now - 604800).all();
  for (const row of results) {
    try { await deliverNotice(db, binding, row.issue, row.version); }
    catch { console.warn('Review ERP notice is pending retry'); }
  }
}
