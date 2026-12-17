-- Include withdrawn corrections. Insertion order is independent of random
-- issue IDs, edits and later workflow events.
CREATE TABLE correction_numbers (
    issue TEXT PRIMARY KEY REFERENCES issues(id),
    doc TEXT NOT NULL REFERENCES documents(id),
    correction_number INTEGER NOT NULL CHECK(correction_number > 0),
    UNIQUE(doc, correction_number)
);
INSERT INTO correction_numbers(issue, doc, correction_number)
    SELECT id, document_id, ROW_NUMBER() OVER (PARTITION BY document_id ORDER BY rowid)
    FROM issues;

CREATE TRIGGER number_correction AFTER INSERT ON issues BEGIN
    INSERT INTO correction_numbers(issue, doc, correction_number)
    VALUES(NEW.id, NEW.document_id, 1 + COALESCE(
        (SELECT MAX(correction_number) FROM correction_numbers WHERE doc=NEW.document_id), 0));
END;
