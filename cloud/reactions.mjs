import library from '../web/emoji.json' with {type:'json'};
import { idPattern, require } from './http.mjs';

const allowed = new Set(library.map(row => row[0]));

export async function readReactions(db, revision) {
  // SQLite returns the emoji in the row that supplied the single MAX.
  return (await db.prepare(`SELECT r.target,r.actor,r.emoji,MAX(r.version) AS version
    FROM review_reactions r WHERE r.revision=? AND (r.target='' OR EXISTS
      (SELECT 1 FROM issues WHERE id=r.target AND revision_id=r.revision AND deleted_at IS NULL)
      OR EXISTS (SELECT 1 FROM shared_markups WHERE id=r.target AND revision_id=r.revision AND deleted_at IS NULL))
    GROUP BY r.target,r.actor`).bind(revision.id).all()).results;
}

export async function react(db, revision, actor, { target, emoji, version }) {
  require(typeof target === 'string' && (target === '' || idPattern.test(target)), 400, 'Invalid markup');
  require(Number.isSafeInteger(version) && version >= 0, 400, 'Invalid reaction version');
  require(allowed.has(emoji) || (emoji === '' && version > 0), 400, 'Choose one emoji');
  const result = await db.prepare(`INSERT INTO review_reactions(revision,target,actor,emoji,version)
    SELECT r.id,?,?,?,?+1 FROM revisions r JOIN active_documents d ON d.id=r.doc JOIN members m ON m.doc=r.doc
    WHERE r.id=? AND m.actor=? AND (?='' OR EXISTS
      (SELECT 1 FROM issues WHERE id=? AND revision_id=r.id AND deleted_at IS NULL)
      OR EXISTS (SELECT 1 FROM shared_markups WHERE id=? AND revision_id=r.id AND deleted_at IS NULL))
      AND ?=COALESCE((SELECT MAX(version) FROM review_reactions WHERE revision=r.id AND target=? AND actor=?),0)
    RETURNING target,actor,emoji,version`)
    .bind(target,actor.id,emoji,version,revision.id,actor.id,target,target,target,version,target,actor.id).first();
  require(result,409,'Reaction changed or markup unavailable. Please try again.');
  return result;
}
