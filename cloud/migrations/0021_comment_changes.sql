-- Existing replies start at version zero. A NULL replacement withdraws a reply.
CREATE TABLE comment_changes (
    comment TEXT NOT NULL REFERENCES comments(id),
    version INTEGER NOT NULL CHECK(version > 0),
    actor TEXT NOT NULL REFERENCES accounts(id),
    changed_at TEXT NOT NULL,
    previous_text TEXT NOT NULL,
    previous_mentions TEXT NOT NULL,
    text TEXT,
    mentions TEXT NOT NULL,
    PRIMARY KEY(comment,version)
);

CREATE VIEW visible_comments AS
    SELECT c.*,c.rowid AS position,COALESCE(h.version,0) AS version,h.changed_at AS edited_at
    FROM comments c LEFT JOIN comment_changes h ON h.comment=c.id
        AND h.version=(SELECT MAX(version) FROM comment_changes WHERE comment=c.id)
    WHERE h.version IS NULL OR h.text IS NOT NULL;

-- A screenshot has the same server-generated ID as the reply. Keep separately
-- submitted evidence accessible through the original approval record.
CREATE VIEW visible_attachments AS
    SELECT a.* FROM attachments a
    WHERE NOT EXISTS (SELECT 1 FROM comment_changes WHERE comment=a.id AND text IS NULL)
       OR EXISTS (SELECT 1 FROM issue_events e WHERE e.issue=a.issue
                  AND json_extract(e.body,'$.evidence_attachment')=a.id);

CREATE TRIGGER apply_comment_change AFTER INSERT ON comment_changes BEGIN
    UPDATE comments SET text=COALESCE(NEW.text,'') WHERE id=NEW.comment;
    DELETE FROM comment_mentions WHERE comment=NEW.comment
        AND recipient NOT IN (SELECT key FROM json_each(NEW.mentions));
    INSERT INTO comment_mentions(comment,recipient,ranges)
        SELECT NEW.comment,key,value FROM json_each(NEW.mentions) WHERE true
        ON CONFLICT(comment,recipient) DO UPDATE SET ranges=excluded.ranges;
    INSERT INTO journal(doc,kind,ref)
        SELECT i.document_id,'comment',i.id FROM issues i JOIN comments c ON c.issue=i.id
        WHERE c.id=NEW.comment;
END;
