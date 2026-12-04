-- Meetings on the database (ARCHITECTURE 20.3). *_json columns hold the domain object exactly as the pipeline handed it over.
CREATE TABLE sessions (
  id                      TEXT PRIMARY KEY,
  owner_id                TEXT REFERENCES users(id) ON DELETE CASCADE,
  state                   TEXT NOT NULL CHECK (state IN ('active','detached','ending','ended','failed')),
  config_json             TEXT NOT NULL,
  source_language         TEXT NOT NULL,
  target_language         TEXT NOT NULL,
  started_at              TEXT NOT NULL,
  started_at_ms           INTEGER NOT NULL,
  ended_at                TEXT,
  ended_at_ms             INTEGER,
  end_reason              TEXT,
  duration_ms             INTEGER NOT NULL,
  notes_info_json         TEXT NOT NULL,
  primary_notes_status    TEXT NOT NULL,
  notes_speakers_revision INTEGER,
  speakers_revision       INTEGER NOT NULL DEFAULT 0,
  speaker_bindings_json   TEXT NOT NULL DEFAULT '{}',
  title                   TEXT,
  imported_from           TEXT CHECK (imported_from IN ('v1','v2')),
  created_at              INTEGER NOT NULL,
  updated_at              INTEGER NOT NULL
);
CREATE INDEX sessions_owner_started ON sessions(owner_id, started_at_ms DESC, id DESC);
CREATE INDEX sessions_started       ON sessions(started_at_ms DESC, id DESC);
CREATE INDEX sessions_expiry        ON sessions(COALESCE(ended_at_ms, started_at_ms));

CREATE TABLE segments (
  session_id   TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  id           TEXT NOT NULL,
  idx          INTEGER NOT NULL,
  start_ms     INTEGER NOT NULL,
  end_ms       INTEGER NOT NULL,
  language     TEXT,
  speaker_id   TEXT,
  segment_json TEXT NOT NULL,
  PRIMARY KEY (session_id, id)
) WITHOUT ROWID;
CREATE INDEX segments_order ON segments(session_id, idx);

CREATE TABLE translations (
  session_id       TEXT NOT NULL,
  segment_id       TEXT NOT NULL,
  status           TEXT NOT NULL,
  language         TEXT NOT NULL,
  translation_json TEXT NOT NULL,
  PRIMARY KEY (session_id, segment_id),
  FOREIGN KEY (session_id, segment_id) REFERENCES segments(session_id, id) ON DELETE CASCADE
) WITHOUT ROWID;

CREATE TABLE notes (
  session_id   TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL CHECK (kind IN ('final','live')),
  position     INTEGER NOT NULL,
  language     TEXT NOT NULL,
  title        TEXT NOT NULL,
  generated_at TEXT NOT NULL,
  notes_json   TEXT NOT NULL,
  PRIMARY KEY (session_id, kind, position)
) WITHOUT ROWID;

CREATE TABLE speakers (
  session_id    TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  id            TEXT NOT NULL,
  ordinal       INTEGER NOT NULL,
  label         TEXT NOT NULL,
  display_name  TEXT,
  origin        TEXT NOT NULL,
  base_origin   TEXT NOT NULL,
  merged_into   TEXT,
  is_local_user INTEGER NOT NULL DEFAULT 0,
  speaker_json  TEXT NOT NULL,
  PRIMARY KEY (session_id, id)
) WITHOUT ROWID;

CREATE TABLE consent_records (
  session_id     TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
  user_id        TEXT,
  notice_version TEXT NOT NULL,
  method         TEXT NOT NULL,
  confirmed_at   TEXT NOT NULL,
  recorded_at    TEXT NOT NULL,
  consent_json   TEXT NOT NULL
);

-- Idempotency of the folder importer (20.9). No FK: the row outlives a deleted session.
CREATE TABLE legacy_imports (
  session_id  TEXT PRIMARY KEY,
  layout      TEXT NOT NULL CHECK (layout IN ('v1','v2')),
  imported_at INTEGER NOT NULL
);
