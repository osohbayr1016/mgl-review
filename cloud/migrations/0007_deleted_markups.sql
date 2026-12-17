ALTER TABLE issues ADD COLUMN deleted_at TEXT;

CREATE TRIGGER cancel_deleted_markup_notices AFTER UPDATE OF deleted_at ON issues
WHEN OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL BEGIN
    UPDATE erp_notices SET outcome='skipped' WHERE issue=NEW.id AND outcome IS NULL;
END;

CREATE TRIGGER reject_deleted_markup_comment BEFORE INSERT ON comments
WHEN EXISTS(SELECT 1 FROM issues WHERE id=NEW.issue AND deleted_at IS NOT NULL) BEGIN
    SELECT RAISE(ABORT,'Markup deleted');
END;

CREATE TRIGGER reject_deleted_markup_attachment BEFORE INSERT ON attachments
WHEN EXISTS(SELECT 1 FROM issues WHERE id=NEW.issue AND deleted_at IS NOT NULL) BEGIN
    SELECT RAISE(ABORT,'Markup deleted');
END;
