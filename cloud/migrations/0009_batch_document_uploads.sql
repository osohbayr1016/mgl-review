CREATE TABLE batch_document_uploads (
    owner TEXT NOT NULL REFERENCES accounts(id),
    project_scope TEXT NOT NULL,
    upload_key TEXT NOT NULL,
    doc TEXT NOT NULL UNIQUE REFERENCES documents(id),
    PRIMARY KEY(owner,project_scope,upload_key)
);
