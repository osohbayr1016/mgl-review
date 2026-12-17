CREATE TABLE erp_notices (
    issue TEXT NOT NULL,
    version INTEGER NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    next_attempt INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    outcome TEXT CHECK(outcome IN ('accepted', 'skipped')),
    PRIMARY KEY (issue, version),
    FOREIGN KEY (issue,version) REFERENCES issue_events(issue,version)
);
CREATE INDEX erp_notices_pending ON erp_notices(next_attempt) WHERE outcome IS NULL;

CREATE TRIGGER queue_erp_notice AFTER INSERT ON issue_events BEGIN
    INSERT INTO erp_notices(issue,version)
    SELECT NEW.issue,NEW.version FROM issues i
    JOIN document_projects p ON p.doc=i.document_id
    WHERE i.id=NEW.issue AND NEW.recipient<>json_extract(NEW.body,'$.actor')
      AND COALESCE(json_extract(NEW.body,'$.kind'),'')<>'markup_edited'
      AND json_extract(NEW.body,'$.after') IN ('open','pending_approval','revision_requested','approved');
END;
