-- Existing rows read the literal default. No revision, preparation or R2 writes.
ALTER TABLE issues ADD COLUMN layer_id TEXT NOT NULL DEFAULT 'base';

CREATE TABLE review_layers (
  revision TEXT PRIMARY KEY REFERENCES revisions(id),
  version INTEGER NOT NULL, layout TEXT NOT NULL, locked TEXT NOT NULL,
  actor TEXT NOT NULL REFERENCES accounts(id), changed TEXT NOT NULL, operation TEXT NOT NULL
);
CREATE TABLE review_layer_history (
  revision TEXT NOT NULL, version INTEGER NOT NULL, actor TEXT NOT NULL,
  changed TEXT NOT NULL, layout TEXT NOT NULL, operation TEXT NOT NULL,
  PRIMARY KEY (revision,version)
);
CREATE TABLE review_personal_views (
  revision TEXT NOT NULL REFERENCES revisions(id), actor TEXT NOT NULL REFERENCES accounts(id),
  version INTEGER NOT NULL, views TEXT NOT NULL, PRIMARY KEY (revision,actor)
);

-- Insert the immutable event first. A stale write cannot run any side effects.
CREATE TRIGGER review_layers_apply AFTER INSERT ON review_layer_history BEGIN
  INSERT INTO journal(doc,kind,ref) SELECT doc,'layers',NEW.revision FROM revisions WHERE id=NEW.revision;
  SELECT CASE WHEN json_extract(NEW.operation,'$.ids') IS NOT NULL AND
    (SELECT count(*) FROM issues WHERE revision_id=NEW.revision AND deleted_at IS NULL
       AND id IN (SELECT value FROM json_each(NEW.operation,'$.ids'))
       AND layer_id NOT IN (SELECT value FROM json_each((SELECT locked FROM review_layers WHERE revision=NEW.revision))))
    <> json_array_length(NEW.operation,'$.ids')
    THEN RAISE(ABORT,'Layer selection changed') END;
  UPDATE issues SET layer_id=json_extract(NEW.operation,'$.to')
    WHERE id IN (SELECT value FROM json_each(NEW.operation,'$.ids')) AND revision_id=NEW.revision;
  UPDATE issues SET layer_id='base' WHERE json_extract(NEW.operation,'$.removed') IS NOT NULL
    AND document_id=(SELECT doc FROM revisions WHERE id=NEW.revision) AND revision_id=NEW.revision
    AND layer_id=json_extract(NEW.operation,'$.removed');
END;
CREATE TRIGGER review_layers_create AFTER INSERT ON review_layers BEGIN
  INSERT INTO review_layer_history VALUES(NEW.revision,NEW.version,NEW.actor,NEW.changed,NEW.layout,NEW.operation);
END;
CREATE TRIGGER review_layers_update AFTER UPDATE ON review_layers BEGIN
  INSERT INTO review_layer_history VALUES(NEW.revision,NEW.version,NEW.actor,NEW.changed,NEW.layout,NEW.operation);
END;
CREATE TRIGGER review_layers_assign BEFORE INSERT ON issues BEGIN
  SELECT CASE WHEN NEW.layer_id<>'base' AND NOT EXISTS (
    SELECT 1 FROM review_layers l,json_each(l.layout,'$.nodes') n WHERE l.revision=NEW.revision_id
    AND json_extract(n.value,'$.id')=NEW.layer_id AND json_extract(n.value,'$.group')=0)
    THEN RAISE(ABORT,'Unknown markup layer') END;
  SELECT CASE WHEN NEW.layer_id IN (SELECT value FROM json_each(
    (SELECT locked FROM review_layers WHERE revision=NEW.revision_id))) THEN RAISE(ABORT,'Locked markup layer') END;
END;
CREATE TRIGGER review_layers_protect BEFORE UPDATE OF shape,deleted_at ON issues BEGIN
  SELECT CASE WHEN OLD.layer_id IN (SELECT value FROM json_each(
    (SELECT locked FROM review_layers WHERE revision=OLD.revision_id))) THEN RAISE(ABORT,'Locked markup layer') END;
END;
