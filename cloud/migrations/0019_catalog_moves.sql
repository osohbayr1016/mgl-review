-- The initial folder is an upload receipt. Keep it valid across moves and retries.
CREATE TABLE catalog_moves (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    doc TEXT NOT NULL REFERENCES documents(id),
    source TEXT REFERENCES review_folders(id),
    destination TEXT REFERENCES review_folders(id),
    actor TEXT NOT NULL REFERENCES accounts(id),
    moved_at TEXT NOT NULL,
    version INTEGER NOT NULL,
    CHECK (source IS NOT destination)
);
CREATE INDEX catalog_moves_doc ON catalog_moves(doc,seq);
CREATE INDEX catalog_moves_source ON catalog_moves(source,seq);
CREATE INDEX catalog_moves_destination ON catalog_moves(destination,seq);

-- An explicit move to the project root must override the initial folder.
CREATE VIEW catalog_locations AS
    SELECT d.id AS doc, f.id AS folder, f.owner AS folder_owner
    FROM documents d
    LEFT JOIN folder_documents initial ON initial.doc=d.id
    LEFT JOIN catalog_moves last ON last.seq=(SELECT MAX(seq) FROM catalog_moves WHERE doc=d.id)
    LEFT JOIN active_folders f ON f.id=CASE WHEN last.seq IS NULL THEN initial.folder ELSE last.destination END;
