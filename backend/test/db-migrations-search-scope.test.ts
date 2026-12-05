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
    expect(migrate(db, readMigrations().filter((m) => m.version <= 7))).toEqual([7]);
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
    db.exec("INSERT INTO search_fts(search_fts, rank) VALUES('integrity-check', 1)");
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
    db.exec("INSERT INTO search_fts(search_fts, rank) VALUES('integrity-check', 1)");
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

  it('the rank-1 integrity check detects a deliberately stale index', () => {
    const db = legacyDb();
    migrate(db);
    const check = (rank: boolean) =>
      db.exec(rank ? "INSERT INTO search_fts(search_fts, rank) VALUES('integrity-check', 1)" : "INSERT INTO search_fts(search_fts) VALUES('integrity-check')");
    expect(() => check(true)).not.toThrow();
    db.exec('DROP TRIGGER search_docs_au');
    db.exec("UPDATE search_docs SET body_norm = 'changed behind the index' WHERE session_id = 'sess-bob'");
    expect(() => check(true)).toThrow();
    db.close();
  });

  describe('results before and after the migration', () => {
    interface Doc { session: string; kind: 'title' | 'notes' | 'segment' | 'translation'; ref: string; ord: number; body: string; notesField?: string }
    const DOCS: Doc[] = [
      { session: 's-a1', kind: 'segment', ref: 'g1', ord: 0, body: "İstanbul'da toplantı yapalım" },
      { session: 's-a1', kind: 'translation', ref: 'g1', ord: 0, body: 'Let us meet in Istanbul for the budget review' },
      { session: 's-a1', kind: 'segment', ref: 'g2', ord: 1, body: 'مرحبا بكم في الاجتماع' },
      { session: 's-a1', kind: 'title', ref: 'title', ord: -1_000_000, body: 'Istanbul budget kickoff' },
      { session: 's-a1', kind: 'notes', ref: 'notes:0:decision:0', ord: -190_000, body: 'Budget approved for Istanbul', notesField: 'decision' },
      { session: 's-a2', kind: 'segment', ref: 'g1', ord: 0, body: 'Budget review meeting notes' },
      { session: 's-a2', kind: 'segment', ref: 'g2', ord: 1, body: 'Istanbul office budget' },
      { session: 's-a3', kind: 'translation', ref: 'g1', ord: 0, body: 'Review of the Istanbul budget again' },
      { session: 's-b1', kind: 'segment', ref: 'g1', ord: 0, body: 'Bob budget review Istanbul toplantısı' },
      { session: 's-b1', kind: 'notes', ref: 'notes:0:title', ord: -200_000, body: 'Bob Istanbul notes', notesField: 'title' },
      { session: 's-n1', kind: 'segment', ref: 'g1', ord: 0, body: 'Ownerless Istanbul budget' },
      { session: 's-n1', kind: 'translation', ref: 'g1', ord: 0, body: 'ownerless review of Istanbul' },
    ];
    const OWNER: Record<string, string | null> = { 's-a1': ANA, 's-a2': ANA, 's-a3': ANA, 's-b1': BOB, 's-n1': null };
    const START: Record<string, number> = { 's-a1': 5000, 's-a2': 4000, 's-a3': 4000, 's-b1': 3000, 's-n1': 2000 };

    function fixture(): DatabaseSync {
      const db = new DatabaseSync(':memory:');
      db.exec('PRAGMA foreign_keys = ON');
      migrate(db, readMigrations().filter((m) => m.version <= 6));
      seedUser(db, ANA);
      seedUser(db, BOB);
      for (const id of Object.keys(OWNER)) seedSession(db, id, OWNER[id]!, START[id]!, []);
      for (const d of DOCS) {
        db.prepare(
          'INSERT INTO search_docs (session_id, kind, ref, ord, notes_field, language, body, body_norm) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        ).run(d.session, d.kind, d.ref, d.ord, d.notesField ?? null, 'tr', d.body, foldForSearch(d.body));
      }
      return db;
    }

    /** The pre-007 search: MATCH over body only, owner filter in SQL, keyset paging (the old repository query). */
    function oldSearch(db: DatabaseSync, scope: { userId: string | null; includeOwnerless: boolean }, tokens: string[], limit: number): string[][] {
      const parts: string[] = [];
      const params: (string | number)[] = [];
      if (scope.userId !== null) {
        parts.push('s.owner_id = ?');
        params.push(scope.userId);
      }
      if (scope.includeOwnerless) parts.push('s.owner_id IS NULL');
      const scopeSql = parts.length ? `(${parts.join(' OR ')})` : '(0)';
      const fts = tokens.map((t) => `"${t}"*`).join(' ');
      const pages: string[][] = [];
      let after: { sm: number; sid: string; ord: number; id: number } | null = null;
      for (;;) {
        const where = ['search_fts MATCH ?', scopeSql];
        const p: (string | number)[] = [fts, ...params];
        if (after) {
          where.push('(s.started_at_ms < ? OR (s.started_at_ms = ? AND (s.id < ? OR (s.id = ? AND (d.ord > ? OR (d.ord = ? AND d.id > ?))))))');
          p.push(after.sm, after.sm, after.sid, after.sid, after.ord, after.ord, after.id);
        }
        const rows = db
          .prepare(
            `SELECT d.id, d.session_id, d.kind, d.ref, d.ord, s.started_at_ms FROM search_fts JOIN search_docs d ON d.id = search_fts.rowid
             JOIN sessions s ON s.id = d.session_id WHERE ${where.join(' AND ')}
             ORDER BY s.started_at_ms DESC, s.id DESC, d.ord ASC, d.id ASC LIMIT ?`,
          )
          .all(...p, limit + 1);
        const page = rows.slice(0, limit);
        pages.push(page.map((r) => `${r.session_id}|${r.kind}|${r.ref}`));
        const last = page[page.length - 1];
        if (rows.length <= limit || !last) return pages;
        after = { sm: Number(last.started_at_ms), sid: String(last.session_id), ord: Number(last.ord), id: Number(last.id) };
      }
    }

    function newSearch(db: DatabaseSync, scope: { userId: string | null; includeOwnerless: boolean }, tokens: string[], limit: number): string[][] {
      const repo = new SqliteMeetingRepository(db);
      const pages: string[][] = [];
      let after = null as ReturnType<SqliteMeetingRepository['search']>['next'];
      const refOf = new Map(db.prepare('SELECT session_id AS s, kind AS k, segment_id AS g, ref AS r, body AS b FROM search_docs').all().map((r) => [`${r.s}|${r.k}|${r.b}`, String(r.r)]));
      for (;;) {
        const page = repo.search({ scope, tokens, limit, after });
        pages.push(page.rows.map((r) => `${r.sessionId}|${r.kind}|${refOf.get(`${r.sessionId}|${r.kind}|${r.text}`)}`));
        if (!page.next) return pages;
        after = page.next;
      }
    }

    const QUERIES: string[][] = [
      ['istanbul'],
      ['ist'],
      ['budget', 'review'],
      ['istanbul', 'budget', 'review'],
      ['toplantı'],
      ['toplanti'],
      ['مرحبا'],
      ['notes'],
      ['ownerless'],
      ['nomatch'],
    ];
    const SCOPES = [
      ['user A', { userId: ANA, includeOwnerless: false }],
      ['user A + ownerless', { userId: ANA, includeOwnerless: true }],
      ['user B', { userId: BOB, includeOwnerless: false }],
      ['ownerless only', { userId: null, includeOwnerless: true }],
    ] as const;

    it.each(SCOPES)('every query returns the same pages for %s (limit 100 and paging by 2)', (_name, scope) => {
      const before = fixture();
      const after = fixture();
      migrate(after);
      let nonEmpty = 0;
      for (const tokens of QUERIES) {
        for (const limit of [100, 2]) {
          const old = oldSearch(before, scope, tokens, limit);
          const now = newSearch(after, scope, tokens, limit);
          expect(now, `${tokens.join(' ')} / ${limit}`).toEqual(old);
          if (old.flat().length > 0) nonEmpty++;
        }
      }
      expect(nonEmpty).toBeGreaterThan(0);
      before.close();
      after.close();
    });
  });
});
