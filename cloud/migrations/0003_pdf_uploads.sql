CREATE TABLE pdf_uploads (
    id TEXT PRIMARY KEY, asset TEXT NOT NULL UNIQUE REFERENCES assets(key),
    r2_id TEXT NOT NULL, document_id TEXT NOT NULL, revision_id TEXT NOT NULL UNIQUE,
    input TEXT NOT NULL, pages INTEGER NOT NULL CHECK(pages BETWEEN 1 AND 200),
    part_bytes INTEGER NOT NULL, expires INTEGER NOT NULL, content_etag TEXT
);
CREATE INDEX pdf_uploads_expiry ON pdf_uploads(expires);
CREATE TABLE pdf_upload_parts (
    upload TEXT NOT NULL REFERENCES pdf_uploads(id), number INTEGER NOT NULL, etag TEXT NOT NULL,
    PRIMARY KEY(upload,number)
);
