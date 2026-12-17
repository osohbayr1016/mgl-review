"""Sheet decisions are independent of assigned correction approvals."""
import json
from datetime import datetime, timezone
from pathlib import Path

from .workflow import Conflict


SCHEMA = """
CREATE TABLE IF NOT EXISTS sheet_reviews(
    revision TEXT NOT NULL REFERENCES revisions(id), page INTEGER NOT NULL,
    version INTEGER NOT NULL CHECK(version>0), status TEXT NOT NULL CHECK(status IN ('reviewing','clear','issues')),
    actor TEXT NOT NULL, name TEXT NOT NULL, changed TEXT NOT NULL, note TEXT NOT NULL,
    total INTEGER NOT NULL CHECK(page BETWEEN 1 AND total), PRIMARY KEY(revision,page,version));
CREATE VIEW IF NOT EXISTS current_sheet_reviews AS
    SELECT s.* FROM sheet_reviews s WHERE NOT EXISTS (
        SELECT 1 FROM sheet_reviews newer WHERE newer.revision=s.revision
        AND newer.page=s.page AND newer.version>s.version);
CREATE TRIGGER IF NOT EXISTS sheet_review_record AFTER INSERT ON sheet_reviews BEGIN
    INSERT INTO live_events(doc,kind,ref) SELECT doc,'sheet_review',id FROM revisions WHERE id=NEW.revision;
END;
"""

# The local revision catalog stores manifest paths. Cache the immutable page count
# at review time to avoid reading every drawing from disk on a catalog request.
SUMMARY = """(SELECT json_object('total',MAX(total),'clear',SUM(status='clear'),
    'issues',SUM(status='issues'),'reviewing',SUM(status='reviewing'))
    FROM current_sheet_reviews WHERE revision=(
      SELECT id FROM revisions WHERE doc=d.id ORDER BY rowid DESC LIMIT 1)) AS review_summary"""


def page_count(revision, page):
    pages = json.loads(Path(revision['manifest']).read_text(encoding='utf-8'))['pages']
    if not 1 <= page <= len(pages):
        raise ValueError('Invalid sheet')
    return len(pages)


def read(service, actor, rev, page, before):
    revision = service.revision(rev, actor)
    if page is None:
        rows = service.db.execute('SELECT * FROM current_sheet_reviews WHERE revision=? ORDER BY page', (rev,))
    else:
        page_count(revision, page)
        if not 0 < before < 2**53:
            raise ValueError('Invalid history cursor')
        rows = service.db.execute('''SELECT * FROM sheet_reviews WHERE revision=? AND page=? AND version<?
            ORDER BY version DESC LIMIT 50''', (rev, page, before))
    return [dict(row) for row in rows]


def record(service, actor, rev, body):
    if body.status not in ('reviewing', 'clear', 'issues') or '\0' in body.note:
        raise ValueError('Invalid review')
    with service.db:
        service.db.execute('BEGIN IMMEDIATE')
        total = page_count(service.revision(rev, actor), body.page)
        current = service.db.execute('SELECT * FROM current_sheet_reviews WHERE revision=? AND page=?',
                                     (rev, body.page)).fetchone()
        mine = current and current['actor'] == actor and current['status'] == 'reviewing'
        allowed = not mine if body.status == 'reviewing' else mine
        if not allowed or body.version != (current['version'] if current else 0):
            raise Conflict('This review changed. Check the current reviewer and try again.')
        row = service.db.execute('''INSERT INTO sheet_reviews(revision,page,version,status,actor,name,changed,note,total)
            VALUES (?,?,?,?,?,?,?,?,?) RETURNING *''', (rev, body.page, body.version+1, body.status, str(actor),
            actor.profile['name'], datetime.now(timezone.utc).isoformat(), body.note.strip(), total)).fetchone()
    return dict(row)


def reviewers(service, actor, revision):
    projects = getattr(actor, 'projects', None)
    scope = None if projects is None else json.dumps(list(projects))
    rows = service.db.execute('''WITH ranked AS (
        SELECT s.*,ROW_NUMBER() OVER(PARTITION BY s.revision,s.page,s.actor ORDER BY s.version DESC) AS attempt
        FROM members m JOIN active_documents d ON d.id=m.doc LEFT JOIN document_projects p ON p.doc=d.id
        JOIN revisions r ON r.doc=d.id JOIN sheet_reviews s ON s.revision=r.id
        WHERE m.actor=? AND (? IS NULL OR p.project IN (SELECT value FROM json_each(?)))
        AND s.status<>'reviewing' AND (? IS NULL OR r.id=?)
    ) SELECT actor,name,COUNT(*) AS completed,SUM(status='clear') AS clear,SUM(status='issues') AS issues,
        MAX(changed) AS last_review FROM ranked WHERE attempt=1 GROUP BY actor
        ORDER BY completed DESC,clear DESC,name,actor''', (actor,scope,scope,revision,revision))
    return [dict(row) for row in rows]
