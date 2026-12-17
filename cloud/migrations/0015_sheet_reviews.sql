-- One append-only stream per immutable sheet. A review is not an issue approval.
CREATE TABLE sheet_reviews (
  revision TEXT NOT NULL REFERENCES revisions(id),
  page INTEGER NOT NULL CHECK(page BETWEEN 1 AND 200),
  version INTEGER NOT NULL CHECK(version > 0),
  status TEXT NOT NULL CHECK(status IN ('reviewing','clear','issues')),
  actor TEXT NOT NULL REFERENCES accounts(id),
  name TEXT NOT NULL, changed TEXT NOT NULL,
  note TEXT NOT NULL CHECK(length(note) <= 1000),
  PRIMARY KEY(revision,page,version)
);
CREATE VIEW current_sheet_reviews AS
  SELECT s.* FROM sheet_reviews s WHERE NOT EXISTS (
    SELECT 1 FROM sheet_reviews newer WHERE newer.revision=s.revision
      AND newer.page=s.page AND newer.version>s.version
  );
CREATE TRIGGER sheet_review_record AFTER INSERT ON sheet_reviews BEGIN
  INSERT INTO journal(doc,kind,ref) SELECT doc,'sheet_review',id FROM revisions WHERE id=NEW.revision;
END;
