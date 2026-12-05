-- Bookmarks of a meeting (ARCHITECTURE §22.4, issue #10).
-- No foreign key to `sessions`: with STORAGE_BACKEND=files that table has no row for the meeting, and with the
-- database backend the row is created asynchronously at the start. MeetingDeletion removes the rows explicitly.
CREATE TABLE bookmarks (
  id               TEXT PRIMARY KEY,
  session_id       TEXT NOT NULL,
  client_id        TEXT NOT NULL,
  at_ms            INTEGER NOT NULL,
  note             TEXT,
  segment_ids_json TEXT NOT NULL,
  created_at       TEXT NOT NULL,
  created_at_ms    INTEGER NOT NULL,
  UNIQUE (session_id, client_id)
);
CREATE INDEX bookmarks_session_idx ON bookmarks (session_id, at_ms);
