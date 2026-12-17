-- NULL is pending, an empty number records a sheet with no reliable match.
ALTER TABLE review_prepared_pages ADD COLUMN sheet_number TEXT;
ALTER TABLE review_prepared_pages ADD COLUMN sheet_title TEXT;
ALTER TABLE review_prepared_pages ADD COLUMN name_after INTEGER NOT NULL DEFAULT 0;
CREATE INDEX review_pending_names ON review_prepared_pages(name_after,revision,page) WHERE sheet_number IS NULL;
