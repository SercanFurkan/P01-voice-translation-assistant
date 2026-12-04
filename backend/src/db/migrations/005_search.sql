-- One row per searchable text; FTS5 indexes only the folded copy (ARCHITECTURE 20.4).
CREATE TABLE search_docs (
  id          INTEGER PRIMARY KEY,
  session_id  TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('title','notes','segment','translation')),
  ref         TEXT NOT NULL,
  ord         INTEGER NOT NULL,
  segment_id  TEXT,
  start_ms    INTEGER,
  language    TEXT,
  notes_field TEXT,
  body        TEXT NOT NULL,
  body_norm   TEXT NOT NULL,
  UNIQUE (session_id, kind, ref)
);
CREATE INDEX search_docs_session ON search_docs(session_id, ord, id);
CREATE VIRTUAL TABLE search_fts USING fts5(
  body_norm, content='search_docs', content_rowid='id',
  tokenize = 'unicode61 remove_diacritics 0', prefix = '2 3'
);
CREATE TRIGGER search_docs_ai AFTER INSERT ON search_docs BEGIN
  INSERT INTO search_fts(rowid, body_norm) VALUES (new.id, new.body_norm);
END;
CREATE TRIGGER search_docs_ad AFTER DELETE ON search_docs BEGIN
  INSERT INTO search_fts(search_fts, rowid, body_norm) VALUES ('delete', old.id, old.body_norm);
END;
CREATE TRIGGER search_docs_au AFTER UPDATE ON search_docs BEGIN
  INSERT INTO search_fts(search_fts, rowid, body_norm) VALUES ('delete', old.id, old.body_norm);
  INSERT INTO search_fts(rowid, body_norm) VALUES (new.id, new.body_norm);
END;
