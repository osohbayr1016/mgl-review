-- Keep the PDF name change and its history in the same write, as for folders.
CREATE TABLE document_renames (
    doc TEXT NOT NULL REFERENCES documents(id),
    version INTEGER NOT NULL,
    old_title TEXT NOT NULL,
    title TEXT NOT NULL,
    actor TEXT NOT NULL REFERENCES accounts(id),
    renamed_at TEXT NOT NULL,
    PRIMARY KEY (doc,version),
    CHECK (old_title <> title)
);

CREATE TRIGGER apply_document_rename AFTER INSERT ON document_renames BEGIN
    UPDATE documents SET title=NEW.title WHERE id=NEW.doc;
END;
