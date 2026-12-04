-- Owner scope token per search document (ARCHITECTURE 21.13): FTS indexes it, so a search MATCH only walks the caller's
-- own documents instead of every user's. 'u<owner id without dashes>' or 'anon' for ownerless sessions.
-- Triggers and index go first so the UPDATE below does not feed the old index.
DROP TRIGGER search_docs_ai;
DROP TRIGGER search_docs_ad;
DROP TRIGGER search_docs_au;
DROP TABLE search_fts;

ALTER TABLE search_docs ADD COLUMN scope_token TEXT NOT NULL DEFAULT 'anon';
UPDATE search_docs SET scope_token = COALESCE(
  (SELECT 'u' || replace(s.owner_id, '-', '') FROM sessions s WHERE s.id = search_docs.session_id), 'anon');

CREATE VIRTUAL TABLE search_fts USING fts5(
  body_norm, scope_token, content='search_docs', content_rowid='id',
  tokenize = 'unicode61 remove_diacritics 0', prefix = '2 3'
);
CREATE TRIGGER search_docs_ai AFTER INSERT ON search_docs BEGIN
  INSERT INTO search_fts(rowid, body_norm, scope_token) VALUES (new.id, new.body_norm, new.scope_token);
END;
CREATE TRIGGER search_docs_ad AFTER DELETE ON search_docs BEGIN
  INSERT INTO search_fts(search_fts, rowid, body_norm, scope_token) VALUES ('delete', old.id, old.body_norm, old.scope_token);
END;
CREATE TRIGGER search_docs_au AFTER UPDATE ON search_docs BEGIN
  INSERT INTO search_fts(search_fts, rowid, body_norm, scope_token) VALUES ('delete', old.id, old.body_norm, old.scope_token);
  INSERT INTO search_fts(rowid, body_norm, scope_token) VALUES (new.id, new.body_norm, new.scope_token);
END;
INSERT INTO search_fts(search_fts) VALUES ('rebuild');
