-- Keep the name change and its history in the same write.
CREATE TABLE folder_renames (
    folder TEXT NOT NULL REFERENCES review_folders(id),
    version INTEGER NOT NULL,
    old_title TEXT NOT NULL,
    title TEXT NOT NULL,
    actor TEXT NOT NULL REFERENCES accounts(id),
    renamed_at TEXT NOT NULL,
    PRIMARY KEY (folder,version),
    CHECK (old_title <> title)
);

CREATE TRIGGER apply_folder_rename AFTER INSERT ON folder_renames BEGIN
    UPDATE review_folders SET title=NEW.title WHERE id=NEW.folder;
END;
