-- Drawing annotations have no assignee, approval state, or notification recipient.
CREATE TABLE shared_markups (
  id TEXT PRIMARY KEY, document_id TEXT NOT NULL, revision_id TEXT NOT NULL,
  page INTEGER NOT NULL CHECK(page BETWEEN 1 AND 200),
  author TEXT NOT NULL REFERENCES accounts(id), instruction TEXT NOT NULL, shape TEXT NOT NULL,
  asset TEXT REFERENCES assets(key), layer_id TEXT NOT NULL DEFAULT 'base',
  version INTEGER NOT NULL DEFAULT 0, changed TEXT NOT NULL, deleted_at TEXT,
  FOREIGN KEY(revision_id,document_id) REFERENCES revisions(id,doc)
);
CREATE INDEX shared_markups_doc ON shared_markups(document_id,revision_id);
CREATE TABLE shared_markup_history (
  markup TEXT NOT NULL REFERENCES shared_markups(id), version INTEGER NOT NULL,
  changed TEXT NOT NULL, instruction TEXT NOT NULL, shape TEXT NOT NULL,
  layer_id TEXT NOT NULL, deleted_at TEXT, PRIMARY KEY(markup,version)
);
CREATE TRIGGER shared_markup_record AFTER INSERT ON shared_markups BEGIN
  INSERT INTO shared_markup_history VALUES(NEW.id,NEW.version,NEW.changed,NEW.instruction,NEW.shape,NEW.layer_id,NULL);
  INSERT INTO journal(doc,kind,ref) VALUES(NEW.document_id,'markup',NEW.id);
END;
CREATE TRIGGER shared_markup_change AFTER UPDATE OF version ON shared_markups BEGIN
  INSERT INTO shared_markup_history VALUES(NEW.id,NEW.version,NEW.changed,NEW.instruction,NEW.shape,NEW.layer_id,NEW.deleted_at);
  INSERT INTO journal(doc,kind,ref) VALUES(NEW.document_id,'markup',NEW.id);
END;

CREATE TRIGGER shared_markup_assign BEFORE INSERT ON shared_markups BEGIN
  SELECT CASE WHEN NEW.layer_id<>'base' AND NOT EXISTS (
    SELECT 1 FROM review_layers l,json_each(l.layout,'$.nodes') n WHERE l.revision=NEW.revision_id
    AND json_extract(n.value,'$.id')=NEW.layer_id AND json_extract(n.value,'$.group')=0)
    THEN RAISE(ABORT,'Unknown markup layer') END;
  SELECT CASE WHEN NEW.layer_id IN (SELECT value FROM json_each(
    (SELECT locked FROM review_layers WHERE revision=NEW.revision_id))) THEN RAISE(ABORT,'Locked markup layer') END;
END;
CREATE TRIGGER shared_markup_protect BEFORE UPDATE OF version ON shared_markups BEGIN
  SELECT CASE WHEN OLD.layer_id IN (SELECT value FROM json_each(
    (SELECT locked FROM review_layers WHERE revision=OLD.revision_id))) THEN RAISE(ABORT,'Locked markup layer') END;
END;
CREATE TRIGGER shared_markup_move AFTER INSERT ON review_layer_history BEGIN
  SELECT CASE WHEN json_extract(NEW.operation,'$.markupIds') IS NOT NULL AND
    (SELECT count(*) FROM shared_markups WHERE revision_id=NEW.revision AND deleted_at IS NULL
       AND id IN (SELECT value FROM json_each(NEW.operation,'$.markupIds'))
       AND layer_id NOT IN (SELECT value FROM json_each((SELECT locked FROM review_layers WHERE revision=NEW.revision))))
    <> json_array_length(NEW.operation,'$.markupIds')
    THEN RAISE(ABORT,'Layer selection changed') END;
  UPDATE shared_markups SET layer_id=json_extract(NEW.operation,'$.to')
    WHERE id IN (SELECT value FROM json_each(NEW.operation,'$.markupIds')) AND revision_id=NEW.revision;
  UPDATE shared_markups SET layer_id='base' WHERE json_extract(NEW.operation,'$.removed') IS NOT NULL
    AND document_id=(SELECT doc FROM revisions WHERE id=NEW.revision) AND revision_id=NEW.revision
    AND layer_id=json_extract(NEW.operation,'$.removed');
END;
