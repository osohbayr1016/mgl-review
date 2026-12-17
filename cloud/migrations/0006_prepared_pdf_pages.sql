CREATE TABLE review_preview_jobs (
  revision TEXT PRIMARY KEY REFERENCES revisions(id),
  next_page INTEGER NOT NULL DEFAULT 1,
  available_at INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  stored_bytes INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','ready','partial'))
);
CREATE INDEX review_preview_due ON review_preview_jobs(state, available_at, lease_until);

CREATE TABLE review_prepared_pages (
  revision TEXT NOT NULL REFERENCES revisions(id),
  page INTEGER NOT NULL CHECK (page BETWEEN 1 AND 200),
  width REAL NOT NULL CHECK (width > 0 AND width <= 100000),
  height REAL NOT NULL CHECK (height > 0 AND height <= 100000),
  scale REAL NOT NULL CHECK (scale > 0 AND scale <= 16),
  PRIMARY KEY (revision,page)
);

CREATE TRIGGER enqueue_review_preview AFTER INSERT ON revisions BEGIN
  INSERT INTO review_preview_jobs(revision) VALUES(NEW.id);
END;

INSERT INTO review_preview_jobs(revision)
SELECT r.id FROM revisions r JOIN assets a ON a.key=r.asset AND a.ready=1;
