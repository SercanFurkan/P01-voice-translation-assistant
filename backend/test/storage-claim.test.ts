import { cpSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/database';
import { silentLogger } from '../src/log';
import { scopeTokenOf } from '../src/db/search-docs';
import { claimLegacySessions } from '../src/storage/claim';
import { DbSessionStore } from '../src/storage/db-session-store';
import { seedUser } from './helpers/store-backends';
import { SAMPLE_ID, SAMPLE_SEGMENTS, sampleView } from './helpers/sample';
import { makeTmpDir } from './helpers/tmp';

const V2 = fileURLToPath(new URL('./fixtures/legacy-v2/', import.meta.url));

describe('claimLegacySessions with a database', () => {
  async function setup() {
    const db = openDatabase(':memory:');
    seedUser(db, 'ana');
    seedUser(db, 'bob');
    const store = new DbSessionStore(db, silentLogger);
    const other = '7f3c9a1b-0000-4000-8000-000000000002';
    await store.init(sampleView({ sessionId: SAMPLE_ID }));
    await store.init(sampleView({ sessionId: other, ownerId: 'bob' }));
    for (const id of [SAMPLE_ID, other]) await store.appendSegment(id, { ...SAMPLE_SEGMENTS[0]!, id: 'seg-x', index: 0 });
    return { db, other };
  }

  it('claims ownerless rows only and reports the count', async () => {
    const { db, other } = await setup();
    const res = await claimLegacySessions(makeTmpDir('p01-claim-'), 'ana', db);
    expect(res).toEqual({ claimed: [], skipped: 0, dbClaimed: 1 });
    const owners = db.prepare('SELECT id, owner_id FROM sessions ORDER BY id').all().map((r) => [r.id, r.owner_id]);
    expect(owners).toEqual([[SAMPLE_ID, 'ana'], [other, 'bob']]);
    expect((await claimLegacySessions(makeTmpDir('p01-claim-'), 'ana', db)).dbClaimed).toBe(0);
  });

  it('also updates the folders (session.json) so an owner-missing import can be repeated', async () => {
    const { db } = await setup();
    const dataDir = makeTmpDir('p01-claim-');
    mkdirSync(join(dataDir, 'sessions'), { recursive: true });
    const id = 'bbbbbbbb-0000-4000-8000-000000000001';
    cpSync(join(V2, id), join(dataDir, 'sessions', id), { recursive: true });
    const res = await claimLegacySessions(dataDir, 'bob', db);
    expect(res.claimed).toEqual([id]);
    expect(JSON.parse(readFileSync(join(dataDir, 'sessions', id, 'session.json'), 'utf8')).ownerId).toBe('bob');
  });

  it('re-tokens the claimed sessions\' search docs in the same transaction; owned docs stay', async () => {
    const { db, other } = await setup();
    const tokenOf = (id: string) => db.prepare('SELECT DISTINCT scope_token AS t FROM search_docs WHERE session_id = ?').all(id).map((r) => r.t);
    const before = Number(db.prepare('SELECT COUNT(*) AS n FROM search_docs WHERE session_id = ?').get(SAMPLE_ID)!.n);
    expect(before).toBeGreaterThan(0);
    expect(tokenOf(SAMPLE_ID)).toEqual(['anon']);
    await claimLegacySessions(makeTmpDir('p01-claim-'), 'ana', db);
    expect(tokenOf(SAMPLE_ID)).toEqual([scopeTokenOf('ana')]);
    expect(tokenOf(other)).toEqual([scopeTokenOf('bob')]);
    const hit = (token: string) =>
      db.prepare('SELECT COUNT(*) AS n FROM search_fts WHERE search_fts MATCH ?').get(`scope_token : ("${token}")`)!.n;
    expect(Number(hit(scopeTokenOf('ana')))).toBe(before);
    expect(Number(hit('anon'))).toBe(0);
    db.exec("INSERT INTO search_fts(search_fts, rank) VALUES('integrity-check', 1)");
  });

  it('rolls the doc re-tokening back when the owner update fails', async () => {
    const { db } = await setup();
    db.exec('CREATE TRIGGER fail_claim BEFORE UPDATE OF owner_id ON sessions BEGIN SELECT RAISE(ABORT, \'boom\'); END');
    await expect(claimLegacySessions(makeTmpDir('p01-claim-'), 'ana', db)).rejects.toThrow();
    expect(db.prepare('SELECT DISTINCT scope_token AS t FROM search_docs WHERE session_id = ?').all(SAMPLE_ID).map((r) => r.t)).toEqual(['anon']);
  });

  it('keeps the old result shape without a database and tolerates a database without the table', async () => {
    expect(await claimLegacySessions(makeTmpDir('p01-claim-'), 'ana')).toEqual({ claimed: [], skipped: 0 });
    const { DatabaseSync } = await import('node:sqlite');
    const bare = new DatabaseSync(':memory:');
    expect((await claimLegacySessions(makeTmpDir('p01-claim-'), 'ana', bare)).dbClaimed).toBe(0);
  });
});
