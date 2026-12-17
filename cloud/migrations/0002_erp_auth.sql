ALTER TABLE sessions ADD COLUMN erp INTEGER NOT NULL DEFAULT 0 CHECK(erp IN (0,1));
CREATE TABLE document_projects (
    doc TEXT PRIMARY KEY REFERENCES documents(id), erp_project TEXT NOT NULL
);
CREATE INDEX documents_project ON document_projects(erp_project,doc);
