-- Translations into extra target languages (ARCHITECTURE 22.1): latest state per (segment, language).
-- translation_json is the SegmentTranslation exactly as the pipeline handed it to the store.
CREATE TABLE extra_translations (
  session_id       TEXT NOT NULL,
  segment_id       TEXT NOT NULL,
  language         TEXT NOT NULL,
  status           TEXT NOT NULL,
  translation_json TEXT NOT NULL,
  PRIMARY KEY (session_id, segment_id, language),
  FOREIGN KEY (session_id, segment_id) REFERENCES segments(session_id, id) ON DELETE CASCADE
) WITHOUT ROWID;
