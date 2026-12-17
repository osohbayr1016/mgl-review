CREATE TABLE native_raster_pages (
    revision TEXT NOT NULL REFERENCES revisions(id),
    page INTEGER NOT NULL CHECK(page BETWEEN 1 AND 200),
    PRIMARY KEY (revision, page)
);
