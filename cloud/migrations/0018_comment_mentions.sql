CREATE TABLE comment_mentions (
    comment TEXT NOT NULL REFERENCES comments(id),
    recipient TEXT NOT NULL REFERENCES accounts(id),
    ranges TEXT NOT NULL,
    seen INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(comment,recipient)
);
CREATE INDEX mentions_inbox ON comment_mentions(recipient);

CREATE TRIGGER check_mention_member BEFORE INSERT ON comment_mentions
WHEN NOT EXISTS (
    SELECT 1 FROM comments c JOIN issues i ON i.id=c.issue
    JOIN members m ON m.doc=i.document_id AND m.actor=NEW.recipient
    WHERE c.id=NEW.comment AND c.actor<>NEW.recipient
)
BEGIN
    SELECT RAISE(ABORT,'Invalid mention recipient');
END;
