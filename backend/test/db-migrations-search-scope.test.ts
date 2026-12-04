import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { migrate, readMigrations } from '../src/db/database';
import { ftsSearchExpression, scopeTokenOf } from '../src/db/search-docs';
import { foldForSearch } from '../src/meetings/search-text';
import { SqliteMeetingRepository } from '../src/meetings/sqlite-repository';

const ANA = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
const BOB = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';

function seedUser(db: DatabaseSync, id: string): void {
  db.prepare('INSERT INTO users (id, name, email, password_hash, created_at) VALUES (?, ?, ?, ?, 1)').run(id, id, `${id}@example.com`, 'h');
}
function seedSession(db: DatabaseSync, id: string, owner: string | null, startedAtMs: number, bodies: string[]): void {
  db.prepare(
    `INSERT INTO sessions (id, owner_id, state, config_json, source_language, target_language, started_at, started_at_ms,
       duration_ms, notes_info_json, primary_notes_status, created_at, updated_at)
     VALUES (?, ?, 'ended', '{}', 'tr', 'en', ?, ?, 0, '{"variants":[]}', 'none', 1, 1)`,
  ).run(id, owner, new Date(startedAtMs).toISOString(), startedAtMs);
  bodies.forEach((body, i) => {
    db.prepare("INSERT INTO search_docs (session_id, kind, ref, ord, body, body_norm) VALUES (?, 'segment', ?, ?, ?, ?)").run(id, `s${i}`, i, body, foldForSearch(body));
  });
}

/** Database at schema 006 with docs of two users and one ownerless meeting, all containing "budget". */
function legacyDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db, readMigrations().filter((m) => m.version <= 6));
  seedUser(db, ANA);
  seedUser(db, BOB);
  seedSession(db, 'sess-ana', ANA, 3000, ['Budget review for Ana', 'Another note']);
  seedSession(db, 'sess-bob', BOB, 2000, ['Budget plan of Bob']);
  seedSession(db, 'sess-anon', null, 1000, ['Budget of nobody']);
  return db;
}

const ftsSessions = (db: DatabaseSync, expr: string): string[] =>
  db
    .prepare('SELECT d.session_id AS s FROM search_fts JOIN search_docs d ON d.id = search_fts.rowid WHERE search_fts MATCH ? ORDER BY d.session_id')
    .all(expr)
    .map((r) => String(r.s));

describe('migration 007_search_scope', () => {
  it('re-tokens existing docs by owner and keeps every result per scope', () => {
    const db = legacyDb();
    expect(migrate(db)).toEqual([7]);
    const tokens = db.prepare('SELECT session_id AS s, scope_token AS t FROM search_docs ORDER BY id').all().map((r) => [r.s, r.t]);
    expect(tokens).toEqual([
      ['sess-ana', scopeTokenOf(ANA)],
      ['sess-ana', scopeTokenOf(ANA)],
      ['sess-bob', scopeTokenOf(BOB)],
      ['sess-anon', 'anon'],
    ]);
    expect(scopeTokenOf(ANA)).toBe('uaaaaaaaa111141118111aaaaaaaaaaaa');

    const repo = new SqliteMeetingRepository(db);
    const search = (userId: string | null, includeOwnerless: boolean) =>
      repo.search({ scope: { userId, includeOwnerless }, tokens: ['budget'], limit: 50, after: null }).rows.map((r) => r.sessionId);
    expect(search(ANA, false)).toEqual(['sess-ana']);
    expect(search(BOB, false)).toEqual(['sess-bob']);
    expect(search(ANA, true)).toEqual(['sess-ana', 'sess-anon']);
    expect(search(null, true)).toEqual(['sess-anon']);
    expect(search(null, false)).toEqual([]);
    db.exec("INSERT INTO search_fts(search_fts) VALUES('integrity-check')");
    db.close();
  });

  it('keeps the FTS index in sync on insert, update and delete', () => {
    const db = legacyDb();
    migrate(db);
    db.prepare("INSERT INTO search_docs (session_id, kind, ref, ord, body, body_norm, scope_token) VALUES ('sess-bob', 'segment', 'new', 9, 'x', 'zebra', ?)").run(scopeTokenOf(BOB));
    expect(ftsSessions(db, `scope_token : ("${scopeTokenOf(BOB)}") AND body_norm : ("zebra"*)`)).toEqual(['sess-bob']);
    db.prepare("UPDATE search_docs SET scope_token = 'anon' WHERE ref = 'new'").run();
    expect(ftsSessions(db, `scope_token : ("${scopeTokenOf(BOB)}") AND body_norm : ("zebra"*)`)).toEqual([]);
    expect(ftsSessions(db, 'scope_token : ("anon") AND body_norm : ("zebra"*)')).toEqual(['sess-bob']);
    db.prepare("DELETE FROM search_docs WHERE ref = 'new'").run();
    expect(ftsSessions(db, 'body_norm : ("zebra"*)')).toEqual([]);
    db.exec("INSERT INTO search_fts(search_fts) VALUES('integrity-check')");
    db.close();
  });

  it('the FTS expression alone never matches another user (SQL owner filter not involved)', () => {
    const db = legacyDb();
    migrate(db);
    const expr = (userId: string | null, own: boolean) => ftsSearchExpression({ userId, includeOwnerless: own }, ['budget'])!;
    expect(ftsSessions(db, expr(ANA, false))).toEqual(['sess-ana']);
    expect(ftsSessions(db, expr(BOB, false))).toEqual(['sess-bob']);
    expect(ftsSessions(db, expr(ANA, true))).toEqual(['sess-ana', 'sess-anon']);
    expect(ftsSessions(db, expr(null, true))).toEqual(['sess-anon']);
    // A document body containing another user's token text is not matched through the body column.
    seedSession(db, 'sess-evil', BOB, 500, [scopeTokenOf(ANA)]);
    expect(ftsSessions(db, ftsSearchExpression({ userId: ANA, includeOwnerless: false }, [scopeTokenOf(ANA)])!)).toEqual([]);
    db.close();
  });

  it('an empty scope or no tokens has no expression', () => {
    expect(ftsSearchExpression({ userId: null, includeOwnerless: false }, ['x'])).toBeNull();
    expect(ftsSearchExpression({ userId: ANA, includeOwnerless: true }, [])).toBeNull();
  });
});
