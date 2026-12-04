import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { migrate } from '../src/db/database';

function fresh(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db);
  return db;
}
const n = (db: DatabaseSync, sql: string): number => Number(db.prepare(sql).get()!.n);
const user = (db: DatabaseSync, id: string): void => {
  db.prepare('INSERT INTO users (id, name, email, password_hash, created_at) VALUES (?, ?, ?, ?, ?)').run(id, id, `${id}@x.test`, 'h', 1);
};

describe('migration 006 usage', () => {
  it('creates the three usage tables with defaults', () => {
    const db = fresh();
    db.prepare("INSERT INTO usage_sessions (session_id, user_id, day, started_at_ms, updated_at_ms, stt_model) VALUES ('s', NULL, '2026-12-04', 1, 1, 'm')").run();
    const row = db.prepare("SELECT * FROM usage_sessions WHERE session_id = 's'").get()!;
    expect(row.stt_audio_ms).toBe(0);
    expect(row.translation_estimated).toBe(0);
    expect(row.cost_micro_usd).toBe(0);
    expect(n(db, 'SELECT COUNT(*) AS n FROM usage_user_days')).toBe(0);
    expect(n(db, 'SELECT COUNT(*) AS n FROM usage_global_days')).toBe(0);
  });

  it('account deletion nulls usage_sessions.user_id and cascades usage_user_days', () => {
    const db = fresh();
    user(db, 'u1');
    db.prepare("INSERT INTO usage_sessions (session_id, user_id, day, started_at_ms, updated_at_ms, stt_model) VALUES ('s', 'u1', 'd', 1, 1, 'm')").run();
    db.prepare("INSERT INTO usage_user_days (user_id, day) VALUES ('u1', 'd')").run();
    db.prepare("DELETE FROM users WHERE id = 'u1'").run();
    expect(db.prepare("SELECT user_id FROM usage_sessions WHERE session_id = 's'").get()!.user_id).toBeNull();
    expect(n(db, 'SELECT COUNT(*) AS n FROM usage_user_days')).toBe(0);
  });

  it('meeting deletion keeps the usage row (no FK to sessions)', () => {
    const db = fresh();
    db.prepare(
      `INSERT INTO sessions (id, owner_id, state, config_json, source_language, target_language, started_at, started_at_ms,
         duration_ms, notes_info_json, primary_notes_status, created_at, updated_at)
       VALUES ('s', NULL, 'ended', '{}', 'tr', 'en', 'x', 1, 0, '{}', 'none', 1, 1)`,
    ).run();
    db.prepare("INSERT INTO usage_sessions (session_id, user_id, day, started_at_ms, updated_at_ms, stt_model) VALUES ('s', NULL, 'd', 1, 1, 'm')").run();
    db.prepare("DELETE FROM sessions WHERE id = 's'").run();
    expect(n(db, 'SELECT COUNT(*) AS n FROM usage_sessions')).toBe(1);
  });
});
