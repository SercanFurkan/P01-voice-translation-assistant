import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../src/db/database';
import { renderNotesDocument, selectNotes } from '../src/export/notes-md';
import { renderTranscriptMarkdown } from '../src/export/transcript-md';
import { renderTranscriptText } from '../src/export/transcript-txt';
import { silentLogger } from '../src/log';
import type { SessionView } from '../src/session/view';
import { SpeakerRegistry } from '../src/speakers/registry';
import { DbSessionStore } from '../src/storage/db-session-store';
import type { SessionStore } from '../src/storage/session-store';
import { openBackend, seedUser } from './helpers/store-backends';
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
    expect(notes.every((r) => r.ord === -1)).toBe(true);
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
    const db = openDatabase(join(root, 'm.db'));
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

  it('a failing write logs no row content', async () => {
    const lines: unknown[] = [];
    const log = { ...silentLogger, error: (...a: unknown[]) => lines.push(a), debug: () => {}, info: () => {}, warn: () => {}, child: () => log } as never;
    const db = openDatabase(':memory:');
    const store = new DbSessionStore(db, log);
    await store.init(sampleView());
    await store.writeRecord(sampleView({ state: 'bogus' as never }));
    expect(JSON.stringify(lines)).not.toContain('Merhaba');
    expect(JSON.stringify(lines)).toContain('errName');
  });
});

describe('DbSessionStore crash safety', () => {
  it('a second connection sees every committed write of a connection that never closed', async () => {
    const root = makeTmpDir();
    const path = join(root, 'crash.db');
    const first = openDatabase(path);
    const store = new DbSessionStore(first, silentLogger);
    await store.init(sampleView({ state: 'active', endedAt: null, durationMs: 0 }));
    for (const s of SAMPLE_SEGMENTS.slice(0, 5)) await store.appendSegment(SAMPLE_ID, s); // seg 5 stays pending
    // no close: this is what a killed process leaves behind
    const second = openDatabase(path);
    const view = (await new DbSessionStore(second, silentLogger).load(SAMPLE_ID))!;
    expect(view.segments).toHaveLength(5);
    expect(view.state).toBe('failed');
    expect(view.segments[4]!.translation).toMatchObject({ status: 'failed', error: { code: 'TRANSLATION_FAILED' } });
    first.close();
    second.close();
  });
});
