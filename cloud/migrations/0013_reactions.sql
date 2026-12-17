-- Empty target means the PDF revision. Empty emoji withdraws a previous reaction.
CREATE TABLE review_reactions (
    revision TEXT NOT NULL REFERENCES revisions(id),
    target TEXT NOT NULL,
    actor TEXT NOT NULL REFERENCES accounts(id),
    version INTEGER NOT NULL CHECK(version > 0),
    emoji TEXT NOT NULL,
    created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (revision,target,actor,version)
);
CREATE TRIGGER record_reaction AFTER INSERT ON review_reactions BEGIN
    INSERT INTO journal(doc,kind,ref) SELECT doc,'reaction',id FROM revisions WHERE id=NEW.revision;
END;
