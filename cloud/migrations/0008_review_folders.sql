CREATE TABLE review_folders (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    owner TEXT NOT NULL REFERENCES accounts(id),
    erp_project TEXT,
    created TEXT NOT NULL
);
CREATE INDEX review_folders_owner ON review_folders(owner,id);

CREATE TABLE folder_documents (
    doc TEXT PRIMARY KEY REFERENCES documents(id),
    folder TEXT NOT NULL REFERENCES review_folders(id),
    upload_key TEXT NOT NULL,
    UNIQUE(folder,upload_key)
);
CREATE INDEX folder_documents_folder ON folder_documents(folder,doc);
