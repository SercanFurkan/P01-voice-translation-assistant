-- OAuth integrations and export jobs (ARCHITECTURE §18, issue #8).
-- Provider tokens are stored only as AES-256-GCM ciphertext (token_ciphertext).

CREATE TABLE integrations (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider         TEXT NOT NULL,
  token_ciphertext TEXT NOT NULL,
  scopes           TEXT NOT NULL,
  account_label    TEXT,
  status           TEXT NOT NULL CHECK (status IN ('connected', 'needs_reauth')),
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL,
  UNIQUE (user_id, provider)
);

CREATE TABLE export_jobs (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id    TEXT NOT NULL,
  destination   TEXT NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('pending', 'done', 'failed')),
  url           TEXT,
  error_code    TEXT,
  error_message TEXT,
  retryable     INTEGER,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX export_jobs_user ON export_jobs(user_id);
