CREATE TABLE deleted_documents (
    doc TEXT PRIMARY KEY REFERENCES documents(id),
    actor TEXT NOT NULL REFERENCES accounts(id),
    deleted_at TEXT NOT NULL,
    version INTEGER NOT NULL
);
CREATE TABLE deleted_folders (
    folder TEXT PRIMARY KEY REFERENCES review_folders(id),
    actor TEXT NOT NULL REFERENCES accounts(id),
    deleted_at TEXT NOT NULL,
    version INTEGER NOT NULL
);
CREATE VIEW active_documents AS SELECT d.* FROM documents d
    WHERE NOT EXISTS (SELECT 1 FROM deleted_documents x WHERE x.doc=d.id);
CREATE VIEW active_folders AS SELECT f.* FROM review_folders f
    WHERE NOT EXISTS (SELECT 1 FROM deleted_folders x WHERE x.folder=f.id);

-- Keep immutable revisions and the original folder association for audit.
-- Release the deterministic upload key so a deliberate re-upload can succeed.
CREATE TRIGGER withdraw_document AFTER INSERT ON deleted_documents BEGIN
    UPDATE erp_notices SET outcome='skipped' WHERE outcome IS NULL
        AND issue IN (SELECT id FROM issues WHERE document_id=NEW.doc);
    UPDATE folder_documents SET upload_key='deleted-' || doc WHERE doc=NEW.doc;
    UPDATE batch_document_uploads SET upload_key='deleted-' || doc WHERE doc=NEW.doc;
    UPDATE review_preview_jobs SET available_at=253402300799,lease_until=0
        WHERE revision IN (SELECT id FROM revisions WHERE doc=NEW.doc) AND state<>'ready';
END;

-- Reject publications that were authorized before a concurrent deletion.
CREATE TRIGGER reject_deleted_folder_upload BEFORE INSERT ON folder_documents
WHEN EXISTS(SELECT 1 FROM deleted_folders WHERE folder=NEW.folder)
BEGIN SELECT RAISE(ABORT,'Catalog item deleted'); END;
CREATE TRIGGER reject_deleted_document_revision BEFORE INSERT ON revisions
WHEN EXISTS(SELECT 1 FROM deleted_documents WHERE doc=NEW.doc)
BEGIN SELECT RAISE(ABORT,'Catalog item deleted'); END;
CREATE TRIGGER reject_deleted_document_issue BEFORE INSERT ON issues
WHEN EXISTS(SELECT 1 FROM deleted_documents WHERE doc=NEW.document_id)
BEGIN SELECT RAISE(ABORT,'Catalog item deleted'); END;
CREATE TRIGGER reject_deleted_document_edit BEFORE UPDATE ON issues
WHEN EXISTS(SELECT 1 FROM deleted_documents WHERE doc=OLD.document_id)
BEGIN SELECT RAISE(ABORT,'Catalog item deleted'); END;
CREATE TRIGGER reject_deleted_document_comment BEFORE INSERT ON comments
WHEN EXISTS(SELECT 1 FROM issues i JOIN deleted_documents x ON x.doc=i.document_id WHERE i.id=NEW.issue)
BEGIN SELECT RAISE(ABORT,'Catalog item deleted'); END;
CREATE TRIGGER reject_deleted_document_attachment BEFORE INSERT ON attachments
WHEN EXISTS(SELECT 1 FROM issues i JOIN deleted_documents x ON x.doc=i.document_id WHERE i.id=NEW.issue)
BEGIN SELECT RAISE(ABORT,'Catalog item deleted'); END;
