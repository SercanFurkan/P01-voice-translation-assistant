-- Owner-scoped glossaries (ARCHITECTURE 22.2). entries_json holds the validated GlossaryEntry[] exactly as stored.
-- owner_id NULL = anonymous local mode (AUTH_REQUIRED=false). Account deletion removes the rows (FK cascade + explicit).
CREATE TABLE glossaries (
  id            TEXT PRIMARY KEY,
  owner_id      TEXT REFERENCES users(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  entries_json  TEXT NOT NULL,
  entry_count   INTEGER NOT NULL,
  created_at    TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  updated_at    TEXT NOT NULL,
  updated_at_ms INTEGER NOT NULL
);
CREATE INDEX glossaries_owner ON glossaries(owner_id, created_at_ms DESC, id DESC);
