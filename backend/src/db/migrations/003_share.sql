-- Sharing: destinations, deliveries and the email send log (ARCHITECTURE §19, issue #9).
-- Webhook URLs and secrets are stored only as AES-256-GCM ciphertext; recipients only as HMAC hashes.

CREATE TABLE share_destinations (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('slack_webhook', 'webhook')),
  name        TEXT NOT NULL,
  ciphertext  TEXT NOT NULL,
  masked_url  TEXT NOT NULL,
  events      TEXT NOT NULL,
  lang        TEXT,
  auto_send   INTEGER NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX share_destinations_user ON share_destinations(user_id);

CREATE TABLE share_deliveries (
  id                 TEXT PRIMARY KEY,
  destination_id     TEXT NOT NULL REFERENCES share_destinations(id) ON DELETE CASCADE,
  session_id         TEXT NOT NULL,
  job_id             TEXT,
  notes_generated_at TEXT NOT NULL,
  trigger            TEXT NOT NULL CHECK (trigger IN ('auto', 'manual')),
  status             TEXT NOT NULL CHECK (status IN ('pending', 'done', 'failed')),
  http_status        INTEGER,
  attempts           INTEGER NOT NULL DEFAULT 0,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL
);
-- One automatic delivery per destination and generated notes (repeated announcements do not resend).
CREATE UNIQUE INDEX share_deliveries_auto_once ON share_deliveries(destination_id, session_id, notes_generated_at) WHERE trigger = 'auto';

CREATE TABLE email_sends (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id       TEXT NOT NULL,
  job_id           TEXT,
  recipient_hashes TEXT NOT NULL,
  recipient_count  INTEGER NOT NULL,
  status           TEXT NOT NULL CHECK (status IN ('pending', 'sent', 'failed')),
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);
CREATE INDEX email_sends_user ON email_sends(user_id, created_at);
CREATE INDEX email_sends_session ON email_sends(session_id);
