CREATE TABLE accounts (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('reviewer','employee')),
    token_hash TEXT NOT NULL UNIQUE, expires INTEGER NOT NULL
);
CREATE TABLE sessions (
    hash TEXT PRIMARY KEY, actor TEXT NOT NULL REFERENCES accounts(id), expires INTEGER NOT NULL
);
CREATE INDEX sessions_expiry ON sessions(expires);
CREATE TABLE login_windows (
    fingerprint TEXT PRIMARY KEY, window INTEGER NOT NULL, attempts INTEGER NOT NULL
);
CREATE INDEX login_windows_expiry ON login_windows(window);

CREATE TABLE documents (id TEXT PRIMARY KEY, title TEXT NOT NULL, owner TEXT NOT NULL REFERENCES accounts(id));
CREATE TABLE members (
    doc TEXT NOT NULL REFERENCES documents(id), actor TEXT NOT NULL REFERENCES accounts(id), PRIMARY KEY(doc,actor)
);
CREATE INDEX members_actor ON members(actor,doc);
CREATE TABLE assets (
    key TEXT PRIMARY KEY, author TEXT NOT NULL REFERENCES accounts(id), bytes INTEGER NOT NULL CHECK(bytes > 0),
    ready INTEGER NOT NULL DEFAULT 0, created TEXT NOT NULL
);
CREATE INDEX assets_author ON assets(author);
CREATE TABLE revisions (
    id TEXT PRIMARY KEY, doc TEXT NOT NULL REFERENCES documents(id), author TEXT NOT NULL REFERENCES accounts(id),
    asset TEXT NOT NULL UNIQUE REFERENCES assets(key), sha256 TEXT NOT NULL, pages INTEGER NOT NULL CHECK(pages BETWEEN 1 AND 200),
    created TEXT NOT NULL, UNIQUE(id,doc)
);
CREATE INDEX revisions_doc ON revisions(doc,created,id);

CREATE TABLE issues (
    id TEXT PRIMARY KEY, document_id TEXT NOT NULL REFERENCES documents(id), revision_id TEXT NOT NULL,
    page INTEGER NOT NULL CHECK(page BETWEEN 1 AND 200), instruction TEXT NOT NULL, shape TEXT NOT NULL,
    assignee TEXT NOT NULL REFERENCES accounts(id), reviewer TEXT NOT NULL REFERENCES accounts(id),
    priority TEXT NOT NULL CHECK(priority IN ('low','normal','high','urgent')), due TEXT,
    status TEXT NOT NULL CHECK(status IN ('open','in_progress','pending_approval','revision_requested','approved')),
    version INTEGER NOT NULL CHECK(version >= 0), evidence_revision TEXT REFERENCES revisions(id),
    evidence_attachment TEXT REFERENCES attachments(id), rejection_reason TEXT, event TEXT NOT NULL,
    FOREIGN KEY(revision_id,document_id) REFERENCES revisions(id,doc), CHECK(assignee <> reviewer)
);
CREATE INDEX issues_doc ON issues(document_id,id);
CREATE INDEX issues_assignee ON issues(assignee,status);
CREATE INDEX issues_reviewer ON issues(reviewer,status);
CREATE TABLE comments (
    id TEXT PRIMARY KEY, issue TEXT NOT NULL REFERENCES issues(id), actor TEXT NOT NULL REFERENCES accounts(id),
    text TEXT NOT NULL, created TEXT NOT NULL
);
CREATE INDEX comments_issue ON comments(issue,created,id);
CREATE TABLE attachments (
    id TEXT PRIMARY KEY, issue TEXT NOT NULL REFERENCES issues(id), actor TEXT NOT NULL REFERENCES accounts(id),
    name TEXT NOT NULL, asset TEXT NOT NULL UNIQUE REFERENCES assets(key), created TEXT NOT NULL
);
CREATE INDEX attachments_issue ON attachments(issue,created,id);
CREATE TABLE issue_events (
    issue TEXT NOT NULL REFERENCES issues(id), version INTEGER NOT NULL, recipient TEXT NOT NULL REFERENCES accounts(id),
    body TEXT NOT NULL, seen INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(issue,version)
);
CREATE INDEX events_recipient ON issue_events(recipient);
CREATE TABLE journal (seq INTEGER PRIMARY KEY AUTOINCREMENT, doc TEXT NOT NULL REFERENCES documents(id), kind TEXT NOT NULL, ref TEXT NOT NULL);
CREATE INDEX journal_doc ON journal(doc,seq);

CREATE TRIGGER record_issue AFTER INSERT ON issues BEGIN
    INSERT INTO journal(doc,kind,ref) VALUES(NEW.document_id,'issue',NEW.id);
    INSERT INTO issue_events(issue,version,recipient,body) VALUES(NEW.id,NEW.version,json_extract(NEW.event,'$.recipient'),NEW.event);
END;
CREATE TRIGGER record_issue_change AFTER UPDATE OF version ON issues BEGIN
    INSERT INTO journal(doc,kind,ref) VALUES(NEW.document_id,'issue',NEW.id);
    INSERT INTO issue_events(issue,version,recipient,body) VALUES(NEW.id,NEW.version,json_extract(NEW.event,'$.recipient'),NEW.event);
END;
CREATE TRIGGER record_comment AFTER INSERT ON comments BEGIN
    INSERT INTO journal(doc,kind,ref) SELECT document_id,'comment',id FROM issues WHERE id=NEW.issue;
END;
CREATE TRIGGER record_attachment AFTER INSERT ON attachments BEGIN
    INSERT INTO journal(doc,kind,ref) SELECT document_id,'attachment',id FROM issues WHERE id=NEW.issue;
END;
CREATE TRIGGER record_revision AFTER INSERT ON revisions BEGIN
    INSERT INTO journal(doc,kind,ref) VALUES(NEW.doc,'revision',NEW.id);
END;
