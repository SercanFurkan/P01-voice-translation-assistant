import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { migrate, openDatabase, readMigrations } from '../src/db/database';
import { foldForSearch } from '../src/meetings/search-text';
import { makeTmpDir } from './helpers/tmp';
import { join } from 'node:path';

function fresh(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db);
  return db;
}
const count = (db: DatabaseSync, table: string): number => Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n);

function seedSession(db: DatabaseSync, id: string): void {
  db.prepare(
    `INSERT INTO sessions (id, owner_id, state, config_json, source_language, target_language, started_at, started_at_ms,
       duration_ms, notes_info_json, primary_notes_status, created_at, updated_at)
     VALUES (?, NULL, 'ended', '{}', 'tr', 'en', '2026-01-01T00:00:00.000Z', 1, 0, '{}', 'none', 1, 1)`,
  ).run(id);
  db.prepare("INSERT INTO segments (session_id, id, idx, start_ms, end_ms, segment_json) VALUES (?, 's1', 0, 0, 1, '{}')").run(id);
  db.prepare("INSERT INTO translations (session_id, segment_id, status, language, translation_json) VALUES (?, 's1', 'done', 'en', '{}')").run(id);
  db.prepare("INSERT INTO notes (session_id, kind, position, language, title, generated_at, notes_json) VALUES (?, 'final', 0, 'en', 't', 'x', '{}')").run(id);
  db.prepare("INSERT INTO speakers (session_id, id, ordinal, label, origin, base_origin, speaker_json) VALUES (?, 'sp1', 1, 'A', 'mic', 'mic', '{}')").run(id);
  db.prepare("INSERT INTO consent_records (session_id, notice_version, method, confirmed_at, recorded_at, consent_json) VALUES (?, 'v1', 'm', 'x', 'y', '{}')").run(id);
  db.prepare("INSERT INTO search_docs (session_id, kind, ref, ord, body, body_norm) VALUES (?, 'segment', 's1', 0, ?, ?)").run(id, 'İstanbul toplantısı', foldForSearch('İstanbul toplantısı'));
}

const match = (db: DatabaseSync, q: string): number =>
  db.prepare('SELECT COUNT(*) AS n FROM search_fts WHERE search_fts MATCH ?').get(q) ? Number(db.prepare('SELECT COUNT(*) AS n FROM search_fts WHERE search_fts MATCH ?').get(q)!.n) : 0;

describe('meetings migrations', () => {
  it('apply on a fresh database', () => {
    const db = fresh();
    for (const t of ['sessions', 'segments', 'translations', 'notes', 'speakers', 'consent_records', 'legacy_imports', 'search_docs', 'search_fts']) {
      expect(() => count(db, t)).not.toThrow();
    }
    db.close();
  });

  it('apply on a database that already has 001-003', () => {
    const db = new DatabaseSync(':memory:');
    expect(migrate(db, readMigrations().filter((m) => m.version <= 3))).toEqual([1, 2, 3]);
    expect(migrate(db)).toEqual(readMigrations().map((m) => m.version).filter((v) => v > 3));
    expect(migrate(db)).toEqual([]);
    db.close();
  });

  it('FTS5 is available and a file database sets synchronous = NORMAL', () => {
    const db = openDatabase(join(makeTmpDir('p01-db-'), 'm.db'));
    expect(db.prepare('SELECT 1 AS ok FROM pragma_compile_options WHERE compile_options = ?').get('ENABLE_FTS5')).toBeDefined();
    expect(Number(db.prepare('PRAGMA synchronous').get()!.synchronous)).toBe(1);
    db.close();
  });

  it('keeps search_fts in sync on insert, update and delete', () => {
    const db = fresh();
    seedSession(db, 'a');
    expect(match(db, '"istanbul"*')).toBe(1);
    expect(match(db, '"toplanti"*')).toBe(1);
    db.prepare("UPDATE search_docs SET body = 'merhaba', body_norm = ? WHERE session_id = 'a'").run('merhaba');
    expect(match(db, '"istanbul"*')).toBe(0);
    expect(match(db, '"merhaba"*')).toBe(1);
    db.prepare("DELETE FROM search_docs WHERE session_id = 'a'").run();
    expect(match(db, '"merhaba"*')).toBe(0);
    db.exec("INSERT INTO search_fts(search_fts, rank) VALUES('integrity-check', 1)");
    db.close();
  });

  it('finds folded Turkish text through the folded column', () => {
    const db = fresh();
    seedSession(db, 'a');
    db.prepare("INSERT INTO search_docs (session_id, kind, ref, ord, body, body_norm) VALUES ('a','segment','s2',2,?,?)").run('ılık su', foldForSearch('ılık su'));
    expect(match(db, '"ilik"*')).toBe(1);
    db.close();
  });

  it('cascades a sessions delete to every child table including FTS', () => {
    const db = fresh();
    seedSession(db, 'a');
    seedSession(db, 'b');
    db.prepare("DELETE FROM sessions WHERE id = 'a'").run();
    for (const t of ['segments', 'translations', 'notes', 'speakers', 'consent_records', 'search_docs']) {
      expect(count(db, t), t).toBe(1);
    }
    expect(match(db, '"istanbul"*')).toBe(1);
    db.prepare("DELETE FROM sessions WHERE id = 'b'").run();
    for (const t of ['segments', 'translations', 'notes', 'speakers', 'consent_records', 'search_docs']) {
      expect(count(db, t), t).toBe(0);
    }
    expect(match(db, '"istanbul"*')).toBe(0);
    db.exec("INSERT INTO search_fts(search_fts, rank) VALUES('integrity-check', 1)");
    db.close();
  });

  it('rejects an invalid session state and a duplicate search doc', () => {
    const db = fresh();
    seedSession(db, 'a');
    expect(() => db.prepare("UPDATE sessions SET state = 'bogus'").run()).toThrow();
    expect(() =>
      db.prepare("INSERT INTO search_docs (session_id, kind, ref, ord, body, body_norm) VALUES ('a','segment','s1',0,'x','x')").run(),
    ).toThrow();
    db.close();
  });
});
