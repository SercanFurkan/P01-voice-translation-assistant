-- Usage and cost records (ARCHITECTURE 21.7). Numbers only, no content.
-- Per meeting. No FK to sessions on purpose: a user must not reset limits or cost history by deleting meetings, and
-- the row holds no content (numbers only). Exception to the per-session table rule of 20.3, see DECISIONS 9.5.
CREATE TABLE usage_sessions (
  session_id                 TEXT PRIMARY KEY,
  user_id                    TEXT REFERENCES users(id) ON DELETE SET NULL,  -- null: anonymous or deleted account
  day                        TEXT NOT NULL,       -- UTC YYYY-MM-DD of the session start
  started_at_ms              INTEGER NOT NULL,
  updated_at_ms              INTEGER NOT NULL,
  stt_model                  TEXT NOT NULL,
  stt_audio_ms               INTEGER NOT NULL DEFAULT 0,
  translation_calls          INTEGER NOT NULL DEFAULT 0,
  translation_input_tokens   INTEGER NOT NULL DEFAULT 0,
  translation_output_tokens  INTEGER NOT NULL DEFAULT 0,
  translation_estimated      INTEGER NOT NULL DEFAULT 0,  -- 1 if any call's tokens were estimated
  notes_live_calls           INTEGER NOT NULL DEFAULT 0,
  notes_final_calls          INTEGER NOT NULL DEFAULT 0,
  notes_translation_calls    INTEGER NOT NULL DEFAULT 0,
  notes_input_tokens         INTEGER NOT NULL DEFAULT 0,
  notes_output_tokens        INTEGER NOT NULL DEFAULT 0,
  cost_micro_usd             INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX usage_sessions_user ON usage_sessions(user_id, started_at_ms);
CREATE INDEX usage_sessions_started ON usage_sessions(started_at_ms);

-- Per user and UTC day of USE (a meeting across midnight counts on both days). Dies with the account.
CREATE TABLE usage_user_days (
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day             TEXT NOT NULL,
  stt_audio_ms    INTEGER NOT NULL DEFAULT 0,
  cost_micro_usd  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
) WITHOUT ROWID;

-- Server totals per UTC day of use; no personal data, kept for the cost guard and accounting.
CREATE TABLE usage_global_days (
  day             TEXT PRIMARY KEY,
  stt_audio_ms    INTEGER NOT NULL DEFAULT 0,
  cost_micro_usd  INTEGER NOT NULL DEFAULT 0,
  sessions        INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
