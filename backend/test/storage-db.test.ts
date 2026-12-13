import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../src/db/database';
import { renderNotesDocument, selectNotes } from '../src/export/notes-md';
import { renderTranscriptMarkdown } from '../src/export/transcript-md';
import { renderTranscriptText } from '../src/export/transcript-txt';
import { createLogger, silentLogger } from '../src/log';
import type { SessionView } from '../src/session/view';
import { SpeakerRegistry } from '../src/speakers/registry';
import { DbSessionStore } from '../src/storage/db-session-store';
import type { SessionStore } from '../src/storage/session-store';
import { openBackend, openTestDatabase, seedUser } from './helpers/store-backends';
import { makeTmpDir } from './helpers/tmp';
import { READY_INFO, SAMPLE_ID, SAMPLE_LIVE, SAMPLE_NOTES_EN, SAMPLE_NOTES_TR, SAMPLE_SEGMENTS, sampleView } from './helpers/sample';

const golden = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const UTC = { timeZone: 'UTC' };

function dbHandle() {
  const h = openBackend('db');
  return { ...h, db: h.db!, store: h.store as DbSessionStore };
}
const docs = (db: DatabaseSync, id = SAMPLE_ID) =>
  db.prepare('SELECT kind, ref, ord, segment_id, start_ms, language, notes_field, body FROM search_docs WHERE session_id = ? ORDER BY ord, id').all(id);
const count = (db: DatabaseSync, table: string) => Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n);

/** The same scripted pipeline run against any store. */
async function script(store: SessionStore, db: DatabaseSync | null): Promise<void> {
  if (db) seedUser(db, 'user-1');
  const identity = {
    ownerId: 'user-1',
    consent: { noticeVersion: 'v1', method: 'user_confirmed', confirmedAt: '2026-11-20T14:02:00.000Z', userId: 'user-1', recordedAt: '2026-11-20T14:03:00.000Z' },
  } as const;
  const base = sampleView({ state: 'active', endedAt: null, durationMs: 0, notes: structuredClone(READY_INFO), ...identity });
  await store.init(base);
  const reg = new SpeakerRegistry();
  reg.bindFinal(0, '1');
  reg.bindFinal(0, '2');
  reg.rename('spk-1', 'Ayşe');
  await store.writeSpeakers(SAMPLE_ID, reg.toFile());
  for (const [i, s] of SAMPLE_SEGMENTS.entries()) {
    const pending = { ...s, translation: { status: 'pending' as const, language: 'en' as const, text: null }, ...(i < 2 ? { speakerId: `spk-${i + 1}` } : {}) };
    await store.appendSegment(SAMPLE_ID, pending);
    if (s.translation && s.translation.status !== 'pending') await store.appendTranslation(SAMPLE_ID, s.id, s.translation);
  }
  await store.writeNotes(SAMPLE_ID, { live: SAMPLE_LIVE, final: [SAMPLE_NOTES_TR, SAMPLE_NOTES_EN], speakersRevision: 3 }, '# md');
  await store.writeTranscripts(SAMPLE_ID, '# t', 't');
  await store.writeRecord(sampleView({ notes: structuredClone(READY_INFO), ...identity }));
}

describe('DbSessionStore equivalence with FileSessionStore', () => {
  async function both() {
    const files = openBackend('files');
    const db = openBackend('db');
    await script(files.store, null);
    await script(db.store, db.db);
    const a = (await files.store.load(SAMPLE_ID))!;
    const b = (await db.store.load(SAMPLE_ID))!;
    return { a, b, db };
  }

  it('load() results are deep-equal (field presence counts)', async () => {
    const { a, b } = await both();
    expect(a.segments).toHaveLength(6);
    expect(b).toStrictEqual(a);
  });

  // Note: the views below are patched (speakers cleared, pending translation restored) to match the golden files, so
  // this test checks rendering of loaded data. The real File <-> Db equivalence is the direct comparison above.
  it('renders byte-identical golden transcript and notes', async () => {
    const { a, b } = await both();
    for (const v of [a, b]) {
      // the golden file shows the never-finished translation as pending; a load reports it failed
      const view: SessionView = { ...v, segments: v.segments.map((s) => (s.id === 'seg-000005' ? SAMPLE_SEGMENTS[4]! : s)), speakers: [], speakerState: undefined };
      expect(renderTranscriptMarkdown({ ...view, finalNotes: [], notes: sampleView().notes }, UTC)).toBe(golden('transcript.md'));
      expect(renderTranscriptText({ ...view, finalNotes: [], notes: sampleView().notes }, UTC)).toBe(golden('transcript.txt'));
      expect(renderTranscriptMarkdown({ ...view, speakers: [] }, UTC)).toBe(golden('transcript-with-notes.md'));
      expect(renderTranscriptText({ ...view, speakers: [] }, UTC)).toBe(golden('transcript-with-notes.txt'));
      expect(renderNotesDocument({ ...view, speakers: [] }, selectNotes({ ...view, speakers: [] }, 'all')!, UTC)).toBe(golden('notes-tr-en.md'));
    }
    expect(renderTranscriptMarkdown(b, UTC)).toBe(renderTranscriptMarkdown(a, UTC));
    expect(renderNotesDocument(b, selectNotes(b, 'all')!, UTC)).toBe(renderNotesDocument(a, selectNotes(a, 'all')!, UTC));
  });
});

describe('DbSessionStore writes', () => {
  it('init creates the session row, consent and owner; writeRecord never touches owner or title', async () => {
    const { db, store } = dbHandle();
    seedUser(db, 'user-1');
    expect(await store.init(sampleView({ state: 'active', endedAt: null, ownerId: 'user-1' }))).toBe(true);
    db.prepare('UPDATE sessions SET title = ? WHERE id = ?').run('Mine', SAMPLE_ID);
    expect(await store.writeRecord(sampleView({ ownerId: undefined, endReason: 'user' }))).toBe(true);
    const row = db.prepare('SELECT owner_id, title, state, end_reason, source_language, started_at_ms, ended_at_ms FROM sessions').get()!;
    expect(row).toMatchObject({ owner_id: 'user-1', title: 'Mine', state: 'ended', end_reason: 'user', source_language: 'tr' });
    expect(row.ended_at_ms).toBe(Date.parse('2026-11-20T14:45:10.000Z'));
  });

  it('writes search docs: segments, done translations only, ready final notes only', async () => {
    const { db, store } = dbHandle();
    await store.init(sampleView({ notes: structuredClone(READY_INFO) }));
    await script(store, db); // idempotent second init
    const d = docs(db) as Array<Record<string, unknown>>;
    const kinds = (k: string) => d.filter((r) => r.kind === k);
    expect(kinds('segment')).toHaveLength(6);
    // done: seg 1, 2, 6 (failed, skipped, pending have no translation doc)
    expect(kinds('translation').map((r) => r.ref)).toEqual(['seg-000001', 'seg-000002', 'seg-000006']);
    expect(kinds('translation')[0]).toMatchObject({ ord: 1, segment_id: 'seg-000001', start_ms: 5000, language: 'en', body: 'Hello, good morning everyone.' });
    expect(kinds('segment')[2]).toMatchObject({ ord: 4, language: 'tr' });
    const notes = kinds('notes');
    expect(notes.length).toBe(2 * 8); // 8 docs per variant
    expect(notes.every((r) => Number(r.ord) < 0 && Number(r.ord) > -1_000_000)).toBe(true); // after the title doc, before segments
    expect(new Set(notes.map((r) => r.ref)).size).toBe(notes.length);
    expect(notes.find((r) => r.notes_field === 'actionItem')).toMatchObject({
      ref: 'notes:0:actionItem:0',
      segment_id: 'seg-000004',
      start_ms: 3_725_000,
      body: 'Kılavuzu | dokümanı güncelle · Ahmet · 2026-11-27',
    });
    expect(notes.find((r) => r.ref === 'notes:0:actionItem:1')).toMatchObject({ segment_id: null, start_ms: null, body: 'Notları gönder' });
    expect(notes.some((r) => String(r.body) === SAMPLE_LIVE.title)).toBe(false); // no live draft docs
    expect(kinds('title')).toHaveLength(0);
  });

  it('a translation leaving `done` removes its doc; retry brings it back; unknown segment ignored', async () => {
    const { db, store } = dbHandle();
    await store.init(sampleView());
    await store.appendSegment(SAMPLE_ID, SAMPLE_SEGMENTS[0]!);
    expect(docs(db).filter((r) => r.kind === 'translation')).toHaveLength(1);
    await store.appendTranslation(SAMPLE_ID, 'seg-000001', { status: 'pending', language: 'en', text: null });
    expect(docs(db).filter((r) => r.kind === 'translation')).toHaveLength(0);
    await store.appendTranslation(SAMPLE_ID, 'seg-000001', { status: 'done', language: 'en', text: 'Again' });
    expect(docs(db).filter((r) => r.kind === 'translation')[0]).toMatchObject({ body: 'Again' });
    expect(await store.appendTranslation(SAMPLE_ID, 'nope', { status: 'done', language: 'en', text: 'x' })).toBe(true);
    expect(count(db, 'translations')).toBe(1);
  });

  it('rewriteSegments replaces rows and docs', async () => {
    const { db, store } = dbHandle();
    await store.init(sampleView());
    await store.rewriteSegments(SAMPLE_ID, SAMPLE_SEGMENTS);
    await store.rewriteSegments(SAMPLE_ID, [SAMPLE_SEGMENTS[0]!]);
    expect(count(db, 'segments')).toBe(1);
    expect(docs(db).map((r) => r.kind)).toEqual(['segment', 'translation']);
  });

  it('writeNotes replaces rows and notes docs; writeTranscripts is a no-op', async () => {
    const { db, store } = dbHandle();
    await store.init(sampleView({ notes: structuredClone(READY_INFO) }));
    await store.writeNotes(SAMPLE_ID, { live: null, final: [SAMPLE_NOTES_TR, SAMPLE_NOTES_EN] });
    await store.writeNotes(SAMPLE_ID, { live: SAMPLE_LIVE, final: [SAMPLE_NOTES_TR] });
    expect(count(db, 'notes')).toBe(2);
    expect(docs(db).filter((r) => r.kind === 'notes')).toHaveLength(8);
    expect(await store.writeTranscripts(SAMPLE_ID, 'a', 'b')).toBe(true);
  });

  it('writes after the session row is gone are no-ops and never recreate it', async () => {
    const { db, store } = dbHandle();
    await store.init(sampleView());
    db.prepare('DELETE FROM sessions WHERE id = ?').run(SAMPLE_ID);
    const view = sampleView();
    for (const ok of [
      await store.writeRecord(view),
      await store.appendSegment(SAMPLE_ID, SAMPLE_SEGMENTS[0]!),
      await store.appendTranslation(SAMPLE_ID, 'seg-000001', { status: 'done', language: 'en', text: 'x' }),
      await store.rewriteSegments(SAMPLE_ID, SAMPLE_SEGMENTS),
      await store.writeSpeakers(SAMPLE_ID, new SpeakerRegistry().toFile()),
      await store.writeNotes(SAMPLE_ID, { live: SAMPLE_LIVE, final: [SAMPLE_NOTES_TR] }),
    ]) {
      expect(ok).toBe(true);
    }
    for (const t of ['sessions', 'segments', 'translations', 'notes', 'speakers', 'search_docs']) expect(count(db, t), t).toBe(0);
    expect(store.isDirty(SAMPLE_ID)).toBe(false);
    expect(await store.load(SAMPLE_ID)).toBeNull();
  });

  it('write failure resolves false, marks dirty and calls the hook; rewrite repairs', async () => {
    const root = makeTmpDir();
    const onWriteError = vi.fn();
    const db = openTestDatabase(join(root, 'm.db'));
    const store = new DbSessionStore(db, silentLogger, { onWriteError });
    await store.init(sampleView());
    // a violated CHECK constraint makes the next write fail
    const bad = sampleView({ state: 'bogus' as never });
    expect(await store.writeRecord(bad)).toBe(false);
    expect(store.isDirty(SAMPLE_ID)).toBe(true);
    expect(onWriteError).toHaveBeenCalledTimes(1);
    expect(await store.rewriteSegments(SAMPLE_ID, [SAMPLE_SEGMENTS[0]!])).toBe(true);
    expect(store.isDirty(SAMPLE_ID)).toBe(false);
    // the failed write rolled back completely and the connection still works
    expect(db.prepare('SELECT state FROM sessions').get()!.state).toBe('ended');
  });

  it('a failing write logs no transcript text (only error name and code)', async () => {
    const lines: string[] = [];
    const log = createLogger({ level: 'debug', sink: (l) => lines.push(l) });
    const db = openDatabase(':memory:');
    const store = new DbSessionStore(db, log);
    await store.init(sampleView());
    // SQLite quotes the offending data in its message; the store must not log it.
    db.exec("CREATE TRIGGER leak BEFORE INSERT ON segments BEGIN SELECT RAISE(ABORT, 'bad ' || new.segment_json); END");
    expect(await store.appendSegment(SAMPLE_ID, SAMPLE_SEGMENTS[0]!)).toBe(false);
    const out = lines.join('\n');
    expect(out).toContain('storage write failed');
    expect(out).toContain('errName');
    expect(out).not.toContain('Merhaba');
    expect(out).not.toContain('good morning');
  });
});

describe('DbSessionStore: init failure', () => {
  it('later writes report failure, and writeRecord / rewriteSegments recreate the meeting', async () => {
    const onWriteError = vi.fn();
    const root = makeTmpDir();
    const db = openTestDatabase(join(root, 'm.db'));
    const store = new DbSessionStore(db, silentLogger, { onWriteError });
    const consent = { noticeVersion: 'v1', method: 'user_confirmed', confirmedAt: '2026-11-20T14:02:00.000Z', userId: 'late', recordedAt: '2026-11-20T14:03:00.000Z' } as const;
    const view = sampleView({ state: 'active', endedAt: null, ownerId: 'late', consent });
    expect(await store.init(view)).toBe(false); // owner account does not exist yet: foreign key
    expect(store.isDirty(SAMPLE_ID)).toBe(true);

    // writes in between must not claim success
    expect(await store.appendSegment(SAMPLE_ID, SAMPLE_SEGMENTS[0]!)).toBe(false);
    expect(await store.appendTranslation(SAMPLE_ID, 'seg-000001', { status: 'done', language: 'en', text: 'x' })).toBe(false);
    expect(await store.writeNotes(SAMPLE_ID, { live: null, final: [] })).toBe(false);
    expect(onWriteError).toHaveBeenCalledTimes(1); // one report per outage, not one per write
    expect(count(db, 'sessions')).toBe(0);

    seedUser(db, 'late'); // the cause went away
    expect(await store.rewriteSegments(SAMPLE_ID, SAMPLE_SEGMENTS)).toBe(true); // repair recreates the row from the init view
    expect(store.isDirty(SAMPLE_ID)).toBe(false);
    expect(await store.writeRecord(sampleView({ ownerId: 'late', consent }))).toBe(true);
    const loaded = (await store.load(SAMPLE_ID))!;
    expect(loaded.segments).toHaveLength(6);
    expect(loaded.state).toBe('ended');
    expect(loaded.ownerId).toBe('late');
    expect(loaded.consent).toMatchObject({ noticeVersion: 'v1' });
    // the row exists now: later writes work normally
    expect(await store.writeNotes(SAMPLE_ID, { live: SAMPLE_LIVE, final: [] })).toBe(true);
  });

  it('writeRecord alone also recreates the row from its view; a failing recovery stays failed', async () => {
    const db = openDatabase(':memory:');
    const store = new DbSessionStore(db, silentLogger);
    expect(await store.init(sampleView({ ownerId: 'late' }))).toBe(false);
    expect(await store.writeRecord(sampleView({ ownerId: 'late' }))).toBe(false);
    expect(await store.appendSegment(SAMPLE_ID, SAMPLE_SEGMENTS[0]!)).toBe(false);
    seedUser(db, 'late');
    expect(await store.writeRecord(sampleView({ ownerId: 'late' }))).toBe(true);
    expect(await store.appendSegment(SAMPLE_ID, SAMPLE_SEGMENTS[0]!)).toBe(true);
    expect(count(db, 'segments')).toBe(1);
  });

  it('a write after a failed init first retries the row; a persisting failure logs once (later at debug)', async () => {
    const lines: string[] = [];
    const onWriteError = vi.fn();
    const db = openDatabase(':memory:');
    const store = new DbSessionStore(db, createLogger({ level: 'debug', sink: (l) => lines.push(l) }), { onWriteError });
    expect(await store.init(sampleView({ ownerId: 'late' }))).toBe(false);
    for (const seg of SAMPLE_SEGMENTS.slice(0, 3)) expect(await store.appendSegment(SAMPLE_ID, seg)).toBe(false);
    const entries = lines.map((l) => JSON.parse(l) as { level: string; msg: string });
    expect(entries.filter((e) => e.level === 'error')).toHaveLength(1);
    expect(entries.filter((e) => e.msg === 'storage write failed again' && e.level === 'debug')).toHaveLength(3);
    expect(onWriteError).toHaveBeenCalledTimes(1);

    seedUser(db, 'late'); // the cause went away: the very next segment write recovers the row, no writeRecord needed
    expect(await store.appendSegment(SAMPLE_ID, SAMPLE_SEGMENTS[0]!)).toBe(true);
    expect(count(db, 'sessions')).toBe(1);
    expect(count(db, 'segments')).toBe(1);
    expect(await store.appendSegment(SAMPLE_ID, SAMPLE_SEGMENTS[1]!)).toBe(true);
  });

  it('forget drops the failed-init view: later writes cannot recreate a deleted meeting', async () => {
    const db = openDatabase(':memory:');
    const store = new DbSessionStore(db, silentLogger);
    expect(await store.init(sampleView({ ownerId: 'late' }))).toBe(false);
    expect(store.isDirty(SAMPLE_ID)).toBe(true);
    store.forget(SAMPLE_ID); // the meeting was deleted (or evicted)
    expect(store.isDirty(SAMPLE_ID)).toBe(false);
    seedUser(db, 'late'); // even with the cause gone
    expect(await store.writeRecord(sampleView({ ownerId: 'late' }))).toBe(true); // no-op
    expect(await store.rewriteSegments(SAMPLE_ID, SAMPLE_SEGMENTS)).toBe(true); // no-op
    expect(await store.appendSegment(SAMPLE_ID, SAMPLE_SEGMENTS[0]!)).toBe(true); // no-op
    expect(count(db, 'sessions')).toBe(0);
    expect(count(db, 'segments')).toBe(0);
    expect(store.isDirty(SAMPLE_ID)).toBe(false);
  });

  it('a deleted meeting stays a no-op (true, not dirty) and is not resurrected', async () => {
    const { db, store } = dbHandle();
    await store.init(sampleView());
    store.clearDirty(SAMPLE_ID);
    db.prepare('DELETE FROM sessions').run();
    expect(await store.appendSegment(SAMPLE_ID, SAMPLE_SEGMENTS[0]!)).toBe(true);
    expect(await store.writeRecord(sampleView())).toBe(true);
    expect(await store.rewriteSegments(SAMPLE_ID, SAMPLE_SEGMENTS)).toBe(true);
    expect(count(db, 'sessions')).toBe(0);
    expect(store.isDirty(SAMPLE_ID)).toBe(false);
  });

  it('a late write of a deleted session clears its stale dirty flag', async () => {
    const db = openDatabase(':memory:');
    const store = new DbSessionStore(db, silentLogger);
    await store.init(sampleView());
    db.exec("CREATE TRIGGER t BEFORE INSERT ON segments BEGIN SELECT RAISE(ABORT, 'x'); END");
    expect(await store.appendSegment(SAMPLE_ID, SAMPLE_SEGMENTS[0]!)).toBe(false);
    expect(store.isDirty(SAMPLE_ID)).toBe(true);
    db.exec('DROP TRIGGER t');
    db.prepare('DELETE FROM sessions').run();
    await store.writeRecord(sampleView());
    expect(store.isDirty(SAMPLE_ID)).toBe(false);
  });

  it('an empty owner id is stored as no owner', async () => {
    const { db, store } = dbHandle();
    expect(await store.init(sampleView({ ownerId: '' }))).toBe(true);
    expect(db.prepare('SELECT owner_id FROM sessions').get()!.owner_id).toBeNull();
  });
});

describe('DbSessionStore: search docs stay consistent', () => {
  it('appendSegment with translation null removes the translation doc', async () => {
    const { db, store } = dbHandle();
    await store.init(sampleView());
    await store.appendSegment(SAMPLE_ID, SAMPLE_SEGMENTS[0]!);
    expect(docs(db).filter((r) => r.kind === 'translation')).toHaveLength(1);
    await store.appendSegment(SAMPLE_ID, { ...SAMPLE_SEGMENTS[0]!, translation: null });
    expect(docs(db).filter((r) => r.kind === 'translation')).toHaveLength(0);
    expect(count(db, 'translations')).toBe(0);
    // the English text exists nowhere any more, so the index must not find it
    expect(db.prepare('SELECT COUNT(*) AS n FROM search_fts WHERE search_fts MATCH ?').get('"morning"*')!.n).toBe(0);
  });

  it('notes docs keep their ids across a notes rewrite (stable cursors); rewriteSegments too', async () => {
    const { db, store } = dbHandle();
    await store.init(sampleView({ notes: structuredClone(READY_INFO) }));
    await store.rewriteSegments(SAMPLE_ID, SAMPLE_SEGMENTS);
    await store.writeNotes(SAMPLE_ID, { live: null, final: [SAMPLE_NOTES_TR, SAMPLE_NOTES_EN] });
    const ids = () => db.prepare('SELECT ref, id, ord FROM search_docs WHERE session_id = ? ORDER BY ref').all(SAMPLE_ID).map((r) => `${r.ref}#${r.id}@${r.ord}`);
    const before = ids();
    await store.writeNotes(SAMPLE_ID, { live: SAMPLE_LIVE, final: [SAMPLE_NOTES_TR, SAMPLE_NOTES_EN] });
    await store.rewriteSegments(SAMPLE_ID, SAMPLE_SEGMENTS);
    expect(ids()).toEqual(before);
    // item ords are distinct and ordered by variant, field and index
    const notesOrds = db.prepare("SELECT ord FROM search_docs WHERE kind = 'notes' ORDER BY ord, id").all().map((r) => Number(r.ord));
    expect(new Set(notesOrds).size).toBe(notesOrds.length);
    // leftovers are removed: fewer items -> fewer docs, FTS stays consistent
    await store.writeNotes(SAMPLE_ID, { live: null, final: [{ ...SAMPLE_NOTES_TR, keyPoints: [] }] });
    expect(docs(db).filter((r) => r.kind === 'notes')).toHaveLength(6);
    await store.rewriteSegments(SAMPLE_ID, [SAMPLE_SEGMENTS[0]!]);
    expect(docs(db).filter((r) => r.kind === 'segment')).toHaveLength(1);
    db.exec("INSERT INTO search_fts(search_fts, rank) VALUES('integrity-check', 1)");
  });
});

describe('DbSessionStore crash safety', () => {
  it('a second connection sees every committed write of a connection that never closed', async () => {
    const root = makeTmpDir();
    const path = join(root, 'crash.db');
    const first = openTestDatabase(path);
    const store = new DbSessionStore(first, silentLogger);
    await store.init(sampleView({ state: 'active', endedAt: null, durationMs: 0 }));
    for (const s of SAMPLE_SEGMENTS.slice(0, 5)) await store.appendSegment(SAMPLE_ID, s); // seg 5 stays pending
    // no close: this is what a killed process leaves behind
    const second = openTestDatabase(path);
    const view = (await new DbSessionStore(second, silentLogger).load(SAMPLE_ID))!;
    expect(view.segments).toHaveLength(5);
    expect(view.state).toBe('failed');
    expect(view.segments[4]!.translation).toMatchObject({ status: 'failed', error: { code: 'TRANSLATION_FAILED' } });
    first.close();
    second.close();
  });
});
