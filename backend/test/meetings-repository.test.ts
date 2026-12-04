import { describe, expect, it } from 'vitest';
import type { SessionId } from '@p01/shared';
import type { SearchQuery, SessionListQuery } from '../src/meetings/repository';
import { ftsSearchExpression, scopeTokenOf } from '../src/db/search-docs';
import { searchTokens } from '../src/meetings/search-text';
import { InvalidSearchTokensError, SqliteMeetingRepository } from '../src/meetings/sqlite-repository';
import { SpeakerRegistry } from '../src/speakers/registry';
import { openBackend, seedUser } from './helpers/store-backends';
import { READY_INFO, SAMPLE_LIVE, SAMPLE_NOTES_EN, SAMPLE_NOTES_TR, SAMPLE_SEGMENTS, sampleView } from './helpers/sample';
import type { SessionView } from '../src/session/view';

const idOf = (n: number): string => `bbbbbbbb-0000-4000-8000-${String(n).padStart(12, '0')}`;
const T0 = Date.parse('2026-11-20T14:00:00.000Z');
const HOUR = 3_600_000;
const iso = (ms: number): string => new Date(ms).toISOString();

function setup() {
  const h = openBackend('db');
  const db = h.db!;
  seedUser(db, 'u1');
  seedUser(db, 'u2');
  return { db, store: h.store, repo: new SqliteMeetingRepository(db) };
}
type Ctx = ReturnType<typeof setup>;

interface Opts {
  owner?: string | null;
  startedAtMs?: number;
  endedAtMs?: number | null;
  state?: SessionView['state'];
  segments?: number;
  src?: 'tr' | 'en' | 'de';
  dst?: 'tr' | 'en' | 'de';
}

/** Create a session through the store, like the pipeline does. */
async function make(c: Ctx, n: number, o: Opts = {}): Promise<string> {
  const id = idOf(n);
  const startedAtMs = o.startedAtMs ?? T0 + n * HOUR;
  const endedAtMs = o.endedAtMs === undefined ? startedAtMs + 1_800_000 : o.endedAtMs;
  const view = sampleView({
    sessionId: id,
    state: o.state ?? (endedAtMs === null ? 'active' : 'ended'),
    startedAt: iso(startedAtMs),
    endedAt: endedAtMs === null ? null : iso(endedAtMs),
    durationMs: 0,
    config: { ...sampleView().config, sourceLanguage: o.src ?? 'tr', targetLanguage: o.dst ?? 'en' },
    ...(o.owner === null ? {} : { ownerId: o.owner ?? 'u1' }),
    segments: [],
  });
  await c.store.init(view);
  for (const s of SAMPLE_SEGMENTS.slice(0, o.segments ?? 2)) await c.store.appendSegment(id, { ...s, id: `${s.id}`, text: s.text });
  return id;
}

const NO_LOADED: ReadonlySet<SessionId> = new Set();
const list = (c: Ctx, q: Partial<SessionListQuery> = {}) =>
  c.repo.listSessions({
    scope: { userId: 'u1', includeOwnerless: false },
    limit: 50,
    after: null,
    fromMs: null,
    toMs: null,
    language: null,
    loadedIds: NO_LOADED,
    ...q,
  });
const ids = (c: Ctx, q: Partial<SessionListQuery> = {}) => list(c, q).items.map((i) => i.sessionId);

describe('SqliteMeetingRepository.listSessions: scope', () => {
  it('user scope sees only own meetings; ownerless only with includeOwnerless; anonymous sees only ownerless', async () => {
    const c = setup();
    const a = await make(c, 1, { owner: 'u1' });
    const b = await make(c, 2, { owner: 'u2' });
    const o = await make(c, 3, { owner: null });
    expect(ids(c)).toEqual([a]);
    expect(ids(c, { scope: { userId: 'u1', includeOwnerless: true } })).toEqual([o, a]);
    expect(ids(c, { scope: { userId: 'u2', includeOwnerless: false } })).toEqual([b]);
    expect(ids(c, { scope: { userId: null, includeOwnerless: true } })).toEqual([o]);
    expect(ids(c, { scope: { userId: null, includeOwnerless: false } })).toEqual([]);
  });
});

describe('SqliteMeetingRepository.listSessions: order, paging, filters', () => {
  it('orders newest first and pages with limit+1 (next only when more exists)', async () => {
    const c = setup();
    const all = [await make(c, 1), await make(c, 2), await make(c, 3)];
    const p1 = list(c, { limit: 2 });
    expect(p1.items.map((i) => i.sessionId)).toEqual([all[2], all[1]]);
    expect(p1.next).toEqual({ startedAtMs: T0 + 2 * HOUR, sessionId: all[1] });
    const p2 = list(c, { limit: 2, after: p1.next });
    expect(p2.items.map((i) => i.sessionId)).toEqual([all[0]]);
    expect(p2.next).toBeNull();
    expect(list(c, { limit: 3 }).next).toBeNull(); // exactly limit rows: no next page
  });

  it('breaks ties on id descending', async () => {
    const c = setup();
    const a = await make(c, 1, { startedAtMs: T0 });
    const b = await make(c, 2, { startedAtMs: T0 });
    expect(ids(c)).toEqual([b, a]);
  });

  it('keyset paging is stable while new sessions are inserted between pages', async () => {
    const c = setup();
    const first = [await make(c, 1), await make(c, 2), await make(c, 3), await make(c, 4)];
    const p1 = list(c, { limit: 2 });
    await make(c, 9, { startedAtMs: T0 + 100 * HOUR }); // newer than everything
    await make(c, 8, { startedAtMs: T0 + 3.5 * HOUR }); // inside the already-served range
    const p2 = list(c, { limit: 2, after: p1.next });
    expect([...p1.items, ...p2.items].map((i) => i.sessionId)).toEqual([first[3], first[2], first[1], first[0]]);
  });

  it('filters by from (inclusive), to (exclusive) and language (source or target)', async () => {
    const c = setup();
    const a = await make(c, 1, { src: 'tr', dst: 'en' });
    const b = await make(c, 2, { src: 'de', dst: 'en' });
    const d = await make(c, 3, { src: 'de', dst: 'tr' });
    expect(ids(c, { fromMs: T0 + 2 * HOUR })).toEqual([d, b]);
    expect(ids(c, { toMs: T0 + 2 * HOUR })).toEqual([a]);
    expect(ids(c, { fromMs: T0 + HOUR, toMs: T0 + 3 * HOUR })).toEqual([b, a]);
    expect(ids(c, { language: 'tr' })).toEqual([d, a]);
    expect(ids(c, { language: 'de' })).toEqual([d, b]);
    expect(ids(c, { language: 'en', fromMs: T0 + 2 * HOUR })).toEqual([b]);
  });
});

describe('SqliteMeetingRepository.listSessions: item rules', () => {
  it('normalises stored live states and pending notes of sessions that are not loaded', async () => {
    const c = setup();
    const id = await make(c, 1, { endedAtMs: null });
    await c.store.writeRecord(
      sampleView({ sessionId: id, state: 'active', endedAt: null, startedAt: iso(T0 + HOUR), notes: { variants: [{ language: 'tr', origin: 'generated', status: 'pending', error: null }] } }),
    );
    const [lost] = list(c).items;
    expect(lost).toMatchObject({ state: 'failed', notesStatus: 'failed' });
    const [live] = list(c, { loadedIds: new Set([id]) }).items;
    expect(live).toMatchObject({ state: 'active', notesStatus: 'pending' });
    for (const state of ['detached', 'ending'] as const) {
      c.db.prepare('UPDATE sessions SET state = ?').run(state);
      expect(list(c).items[0]!.state).toBe('failed');
    }
    c.db.prepare("UPDATE sessions SET state = 'ended'").run();
    expect(list(c).items[0]!.state).toBe('ended');
  });

  it('computes duration (ended: ended-started; else max(record, last segment end)) and segmentCount', async () => {
    const c = setup();
    const ended = await make(c, 1, { segments: 3 });
    const running = await make(c, 2, { endedAtMs: null, segments: 2 });
    const empty = await make(c, 3, { endedAtMs: null, segments: 0 });
    const byId = new Map(list(c).items.map((i) => [i.sessionId, i]));
    expect(byId.get(ended)).toMatchObject({ durationMs: 1_800_000, segmentCount: 3 });
    expect(byId.get(running)).toMatchObject({ durationMs: 9400 + 2600, segmentCount: 2 }); // last segment end 12 000
    expect(byId.get(empty)).toMatchObject({ durationMs: 0, segmentCount: 0 });
    await c.store.writeRecord(sampleView({ sessionId: empty, state: 'active', endedAt: null, startedAt: iso(T0 + 3 * HOUR), durationMs: 5000 }));
    expect(list(c).items.find((i) => i.sessionId === empty)!.durationMs).toBe(5000);
  });

  it('reports config fields as the API returns them', async () => {
    const c = setup();
    await make(c, 1, { src: 'de', dst: 'en' });
    expect(list(c).items[0]).toMatchObject({
      sourceLanguage: 'de',
      targetLanguage: 'en',
      bidirectional: true,
      notesLanguages: ['tr', 'en'],
      notesStatus: 'not_started',
      startedAt: iso(T0 + HOUR),
      endedAt: iso(T0 + HOUR + 1_800_000),
    });
  });

  it('speakerNames = active root speakers by ordinal with current names, capped at 20', async () => {
    const c = setup();
    const id = await make(c, 1, { segments: 0 });
    const reg = new SpeakerRegistry();
    for (let i = 1; i <= 25; i++) reg.bindFinal(0, String(i));
    reg.rename('spk-2', 'Mehmet');
    reg.merge(['spk-3'], 'spk-1');
    await c.store.writeSpeakers(id, reg.toFile());
    // segments of speakers 3 (merged into 1), 2 and 5; speaker 4 and others never speak
    const seg = SAMPLE_SEGMENTS[0]!;
    await c.store.appendSegment(id, { ...seg, id: 'x1', index: 0, speakerId: 'spk-3' });
    await c.store.appendSegment(id, { ...seg, id: 'x2', index: 1, speakerId: 'spk-2' });
    await c.store.appendSegment(id, { ...seg, id: 'x3', index: 2, speakerId: 'spk-5' });
    expect(list(c).items[0]!.speakerNames).toEqual(['Speaker 1', 'Mehmet', 'Speaker 5']);
    for (let i = 0; i < 25; i++) await c.store.appendSegment(id, { ...seg, id: `y${i}`, index: 10 + i, speakerId: `spk-${i + 1}` });
    expect(list(c).items[0]!.speakerNames).toHaveLength(20);
  });

  it('sessions without speakers have none', async () => {
    const c = setup();
    await make(c, 1);
    expect(list(c).items[0]!.speakerNames).toEqual([]);
  });
});

describe('display title (ARCHITECTURE 20.8)', () => {
  it('user title > primary ready final > other ready final > live draft > null', async () => {
    const c = setup();
    const id = await make(c, 1);
    const title = () => list(c).items[0]!;
    expect(title()).toMatchObject({ title: null, customTitle: false });

    await c.store.writeNotes(id, { live: SAMPLE_LIVE, final: [] });
    expect(title()).toMatchObject({ title: 'Canlı notlar', customTitle: false });

    // only the en variant is ready: it wins over the draft
    const enOnly = { variants: [{ language: 'tr', origin: 'generated', status: 'failed', error: null }, { language: 'en', origin: 'translated', status: 'ready', error: null }] } as const;
    await c.store.writeRecord(sampleView({ sessionId: id, startedAt: iso(T0 + HOUR), endedAt: iso(T0 + HOUR + 1_800_000), notes: structuredClone(enOnly) as never }));
    await c.store.writeNotes(id, { live: SAMPLE_LIVE, final: [SAMPLE_NOTES_EN] });
    expect(title()).toMatchObject({ title: 'Release planning', customTitle: false });

    await c.store.writeRecord(sampleView({ sessionId: id, startedAt: iso(T0 + HOUR), endedAt: iso(T0 + HOUR + 1_800_000), notes: structuredClone(READY_INFO) }));
    await c.store.writeNotes(id, { live: SAMPLE_LIVE, final: [SAMPLE_NOTES_TR, SAMPLE_NOTES_EN] });
    expect(title()).toMatchObject({ title: 'Sürüm planlaması', customTitle: false });

    c.repo.setTitle(id, 'Benim toplantım');
    expect(title()).toMatchObject({ title: 'Benim toplantım', customTitle: true });
    c.repo.setTitle(id, null);
    expect(title()).toMatchObject({ title: 'Sürüm planlaması', customTitle: false });
  });
});

describe('SqliteMeetingRepository.search', () => {
  async function corpus() {
    const c = setup();
    const a = await make(c, 1, { segments: 0 });
    const seg = (n: number, text: string, translation: string | null) => ({
      ...SAMPLE_SEGMENTS[0]!,
      id: `seg-${n}`,
      index: n - 1,
      startMs: n * 1000,
      endMs: n * 1000 + 500,
      text,
      language: 'tr' as const,
      translation: translation === null ? null : { status: 'done' as const, language: 'en' as const, text: translation },
    });
    await c.store.appendSegment(a, seg(1, "İstanbul'da toplantı yapalım", 'Let us meet in Istanbul'));
    await c.store.appendSegment(a, seg(2, 'Hava çok ılık bugün', 'The weather is warm today'));
    await c.store.appendSegment(a, seg(3, 'مرحبا بكم في الاجتماع', 'Welcome to the meeting'));
    await c.store.writeRecord(sampleView({ sessionId: a, startedAt: iso(T0 + HOUR), endedAt: iso(T0 + 2 * HOUR), notes: structuredClone(READY_INFO) }));
    await c.store.writeNotes(a, { live: SAMPLE_LIVE, final: [{ ...SAMPLE_NOTES_TR, decisions: [{ text: 'Lansman İstanbul etkinliğinde', sourceSegmentIds: ['seg-2'] }] }] });
    const b = await make(c, 2, { segments: 0, owner: 'u2' });
    await c.store.appendSegment(b, seg(1, 'İstanbul başka kullanıcıya ait', null));
    return { c, a, b };
  }
  const q = (text: string, extra: Partial<SearchQuery> = {}): SearchQuery => {
    const r = searchTokens(text);
    if (!r.ok) throw new Error('bad query');
    return { scope: { userId: 'u1', includeOwnerless: false }, tokens: r.tokens, limit: 50, after: null, ...extra };
  };
  const found = (c: Ctx, text: string, extra: Partial<SearchQuery> = {}) => c.repo.search(q(text, extra));

  it('folds Turkish both ways and matches prefixes ("İstanbul\'da" for "istanbul")', async () => {
    const { c } = await corpus();
    for (const text of ['istanbul', 'İSTANBUL', 'İstanbul']) {
      const kinds = found(c, text).rows.map((r) => `${r.kind}:${r.segmentId ?? ''}`);
      expect(kinds, text).toEqual(['notes:seg-2', 'segment:seg-1', 'translation:seg-1']);
    }
    expect(found(c, 'ILIK').rows.map((r) => r.text)).toEqual(['Hava çok ılık bugün']);
    expect(found(c, 'ılık').rows).toHaveLength(1);
    expect(found(c, 'toplanti').rows[0]!.text).toContain('toplantı');
  });

  it('requires every token (AND) and finds Arabic with or without marks', async () => {
    const { c } = await corpus();
    expect(found(c, 'istanbul toplanti').rows.map((r) => r.kind)).toEqual(['segment']);
    expect(found(c, 'istanbul ılık').rows).toEqual([]);
    expect(found(c, 'مرحبا').rows.map((r) => r.segmentId)).toEqual(['seg-3']);
    expect(found(c, 'مَرْحَبًا').rows).toHaveLength(1);
  });

  it('returns hit metadata: segmentId, startMs, language, notesField, title and session fields', async () => {
    const { c, a } = await corpus();
    const rows = found(c, 'istanbul').rows;
    expect(rows[0]).toMatchObject({
      sessionId: a,
      sessionTitle: 'Sürüm planlaması',
      sessionStartedAt: iso(T0 + HOUR),
      kind: 'notes',
      segmentId: 'seg-2',
      startMs: 2000,
      language: 'tr',
      notesField: 'decision',
      text: 'Lansman İstanbul etkinliğinde',
    });
    expect(rows[1]).toMatchObject({ kind: 'segment', segmentId: 'seg-1', startMs: 1000, language: 'tr', notesField: null });
    expect(rows[2]).toMatchObject({ kind: 'translation', language: 'en', startMs: 1000, text: 'Let us meet in Istanbul' });
  });

  it('title hits come first in a meeting and follow setTitle (set, replace, clear)', async () => {
    const { c, a } = await corpus();
    c.repo.setTitle(a, 'İstanbul gezisi');
    let rows = found(c, 'istanbul').rows;
    expect(rows[0]).toMatchObject({ kind: 'title', sessionTitle: 'İstanbul gezisi', segmentId: null, startMs: null, notesField: null });
    expect(rows).toHaveLength(4);
    c.repo.setTitle(a, 'Ankara');
    expect(found(c, 'istanbul').rows.some((r) => r.kind === 'title')).toBe(false);
    expect(found(c, 'ankara').rows).toHaveLength(1);
    c.repo.setTitle(a, null);
    expect(found(c, 'ankara').rows).toHaveLength(0);
    rows = found(c, 'istanbul').rows;
    expect(rows.every((r) => r.sessionTitle === 'Sürüm planlaması')).toBe(true);
  });

  it('is scoped to the caller and finds nothing for unrelated text', async () => {
    const { c, b } = await corpus();
    expect(found(c, 'kullaniciya').rows).toEqual([]);
    expect(found(c, 'kullaniciya', { scope: { userId: 'u2', includeOwnerless: false } }).rows.map((r) => r.sessionId)).toEqual([b]);
    expect(found(c, 'zzzzzz')).toEqual({ rows: [], next: null });
  });

  it('orders newest meeting first, then ord, and pages with a stable cursor', async () => {
    const c = setup();
    const s1 = await make(c, 1, { segments: 0 });
    const s2 = await make(c, 2, { segments: 0 });
    for (const [id, n] of [[s1, 1], [s2, 2]] as const) {
      for (let i = 1; i <= 2; i++) {
        await c.store.appendSegment(id, { ...SAMPLE_SEGMENTS[0]!, id: `m${n}${i}`, index: i - 1, text: `common word ${n}${i}`, translation: null });
      }
    }
    const all = found(c, 'common').rows.map((r) => r.segmentId);
    expect(all).toEqual(['m21', 'm22', 'm11', 'm12']);
    const collected: Array<string | null> = [];
    let after: SearchQuery['after'] = null;
    for (let guard = 0; guard < 10; guard++) {
      const page = c.repo.search(q('common', { limit: 1, after }));
      collected.push(...page.rows.map((r) => r.segmentId));
      if (page.rows.length === 1 && page.next === null) break;
      if (guard === 0) {
        // a new newer meeting must not shift or repeat the following pages
        const s3 = await make(c, 3, { segments: 0 });
        await c.store.appendSegment(s3, { ...SAMPLE_SEGMENTS[0]!, id: 'm31', index: 0, text: 'common word 31', translation: null });
      }
      after = page.next;
      if (!after) break;
    }
    expect(collected).toEqual(all);
  });

  it('a prefix needs at least the token; one-letter noise does not match', async () => {
    const { c } = await corpus();
    expect(found(c, 'istanbulx').rows).toEqual([]);
  });
});

describe('SqliteMeetingRepository: meta, delete, ownership, expiry', () => {
  it('getMeta reports stored state and null for unknown ids', async () => {
    const c = setup();
    const id = await make(c, 1, { endedAtMs: null });
    expect(c.repo.getMeta(id)).toEqual({ sessionId: id, ownerId: 'u1', storedState: 'active', startedAtMs: T0 + HOUR, endedAtMs: null, title: null, customTitle: false });
    expect(c.repo.getMeta(idOf(99))).toBeNull();
    expect(c.repo.setTitle(idOf(99), 'x')).toBeNull();
    expect(c.repo.setTitle(id, 'Hello')).toMatchObject({ title: 'Hello', customTitle: true });
  });

  it('deleteSession removes every row and doc in one go, is idempotent and keeps other sessions', async () => {
    const c = setup();
    const a = await make(c, 1, { segments: 2 });
    const keep = await make(c, 2, { segments: 2 });
    const reg = new SpeakerRegistry();
    reg.bindFinal(0, '1');
    for (const id of [a, keep]) {
      await c.store.writeSpeakers(id, reg.toFile());
      await c.store.writeNotes(id, { live: SAMPLE_LIVE, final: [SAMPLE_NOTES_TR] });
    }
    c.repo.setTitle(a, 'weg');
    c.db.prepare("INSERT INTO consent_records (session_id, notice_version, method, confirmed_at, recorded_at, consent_json) VALUES (?, 'v', 'm', 'x', 'y', '{}')").run(a);
    expect(c.repo.deleteSession(a)).toBe(true);
    for (const t of ['sessions', 'segments', 'translations', 'notes', 'speakers', 'consent_records', 'search_docs']) {
      const col = t === 'sessions' ? 'id' : 'session_id';
      expect(Number(c.db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE ${col} = ?`).get(a)!.n), t).toBe(0);
    }
    expect(Number(c.db.prepare('SELECT COUNT(*) AS n FROM search_docs WHERE session_id = ?').get(keep)!.n)).toBeGreaterThan(0);
    expect(ids(c)).toEqual([keep]);
    expect(c.repo.search({ scope: { userId: 'u1', includeOwnerless: false }, tokens: ['weg'], limit: 5, after: null }).rows).toEqual([]);
    expect(c.repo.deleteSession(a)).toBe(false);
    expect(c.repo.deleteSession(idOf(77))).toBe(false);
    c.db.exec("INSERT INTO search_fts(search_fts, rank) VALUES('integrity-check', 1)");
  });

  it('deleteSession keeps the legacy_imports row', async () => {
    const c = setup();
    const a = await make(c, 1);
    c.db.prepare("INSERT INTO legacy_imports (session_id, layout, imported_at) VALUES (?, 'v2', 1)").run(a);
    c.repo.deleteSession(a);
    expect(Number(c.db.prepare('SELECT COUNT(*) AS n FROM legacy_imports').get()!.n)).toBe(1);
  });

  it('sessionIdsOwnedBy lists every state, oldest first, only for that user', async () => {
    const c = setup();
    const b = await make(c, 2);
    const a = await make(c, 1, { endedAtMs: null });
    await make(c, 3, { owner: 'u2' });
    await make(c, 4, { owner: null });
    expect(c.repo.sessionIdsOwnedBy('u1')).toEqual([a, b]);
    expect(c.repo.sessionIdsOwnedBy('nobody')).toEqual([]);
  });

  it('expiredSessionIds: cutoff exclusive, COALESCE(ended, started), oldest first, any owner/state, limited', async () => {
    const c = setup();
    const old1 = await make(c, 1, { startedAtMs: T0, endedAtMs: T0 + 1000 });
    const old2 = await make(c, 2, { startedAtMs: T0 + 10, endedAtMs: null, state: 'active', owner: null });
    const edge = await make(c, 3, { startedAtMs: T0 + 20, endedAtMs: T0 + 5000, owner: 'u2' });
    await make(c, 4, { startedAtMs: T0 - 99999, endedAtMs: T0 + 6000 }); // started long ago but ended late
    expect(c.repo.expiredSessionIds(T0 + 1000, 10)).toEqual([old2]); // old1 ended exactly at the cutoff: kept
    expect(c.repo.expiredSessionIds(T0 + 1001, 10)).toEqual([old2, old1]);
    expect(c.repo.expiredSessionIds(T0 + 5001, 10)).toEqual([old2, old1, edge]);
    expect(c.repo.expiredSessionIds(T0 + 5001, 2)).toEqual([old2, old1]);
    // keyset: strictly after a (COALESCE(ended, started), id) position, ties broken by id
    expect(c.repo.expiredSessionIds(T0 + 5001, 10, { endedOrStartedMs: T0 + 10, sessionId: old2 })).toEqual([old1, edge]);
    expect(c.repo.expiredSessionIds(T0 + 5001, 10, { endedOrStartedMs: T0 + 1000, sessionId: old1 })).toEqual([edge]);
    expect(c.repo.expiredSessionIds(T0 + 5001, 10, { endedOrStartedMs: T0 + 5000, sessionId: edge })).toEqual([]);
    expect(c.repo.expiredSessionIds(T0 + 5001, 10, { endedOrStartedMs: T0 + 1000, sessionId: '' })).toEqual([old1, edge]);
    expect(c.repo.expiredSessionIds(T0 + 5001, 10, null)).toEqual([old2, old1, edge]);
  });
});

describe('SqliteMeetingRepository: consistency with load', () => {
  it('a ready primary notes status without stored final notes is failed (like restore) unless the session is loaded', async () => {
    const c = setup();
    const id = await make(c, 1);
    await c.store.writeRecord(sampleView({ sessionId: id, startedAt: iso(T0 + HOUR), endedAt: iso(T0 + HOUR + 1_800_000), notes: structuredClone(READY_INFO) }));
    expect(list(c).items[0]!.notesStatus).toBe('failed');
    expect(list(c, { loadedIds: new Set([id]) }).items[0]!.notesStatus).toBe('ready');
    await c.store.writeNotes(id, { live: null, final: [SAMPLE_NOTES_TR, SAMPLE_NOTES_EN] });
    expect(list(c).items[0]!.notesStatus).toBe('ready');
    // and the real load agrees
    expect((await c.store.load(id))!.notes.variants[0]!.status).toBe('ready');
  });

  it('a speaker with a dangling merged_into counts as itself (like resolve.ts)', async () => {
    const c = setup();
    const id = await make(c, 1, { segments: 0 });
    const reg = new SpeakerRegistry();
    reg.bindFinal(0, '1');
    reg.bindFinal(0, '2');
    await c.store.writeSpeakers(id, reg.toFile());
    c.db.prepare("UPDATE speakers SET merged_into = 'spk-gone' WHERE id = 'spk-2'").run();
    await c.store.appendSegment(id, { ...SAMPLE_SEGMENTS[0]!, id: 'x1', index: 0, speakerId: 'spk-2' });
    expect(list(c).items[0]!.speakerNames).toEqual(['Speaker 2']);
  });

  it('a search cursor taken before a notes rewrite yields no duplicates', async () => {
    const c = setup();
    const id = await make(c, 1, { segments: 0 });
    await c.store.writeRecord(sampleView({ sessionId: id, startedAt: iso(T0 + HOUR), endedAt: iso(T0 + HOUR + 1_800_000), notes: structuredClone(READY_INFO) }));
    const notes = { ...SAMPLE_NOTES_TR, keyPoints: [1, 2, 3, 4].map((n) => ({ text: `needle point ${n}`, sourceSegmentIds: [] })), decisions: [] };
    await c.store.writeNotes(id, { live: null, final: [notes] });
    const tokens = ['needle'];
    const scope = { userId: 'u1', includeOwnerless: false };
    const p1 = c.repo.search({ scope, tokens, limit: 2, after: null });
    await c.store.writeNotes(id, { live: null, final: [notes] }); // regenerated notes
    const p2 = c.repo.search({ scope, tokens, limit: 10, after: p1.next });
    const texts = [...p1.rows, ...p2.rows].map((r) => r.text);
    expect(texts).toEqual([1, 2, 3, 4].map((n) => `needle point ${n}`));
  });

  it('rejects tokens that did not come from searchTokens', () => {
    const c = setup();
    const scope = { userId: 'u1', includeOwnerless: false };
    for (const tokens of [['a'], ['"x"*'], ['ok', 'a b'], Array.from({ length: 9 }, (_, i) => `tok${i}`)]) {
      expect(() => c.repo.search({ scope, tokens, limit: 5, after: null })).toThrow(InvalidSearchTokensError);
    }
  });
});

describe('search owner scope (ARCHITECTURE §21.13)', () => {
  async function scoped() {
    const c = setup();
    const own = async (n: number, owner: string | null, text: string) => {
      const id = await make(c, n, { segments: 0, ...(owner === null ? { owner: null } : { owner }) });
      await c.store.appendSegment(id, { ...SAMPLE_SEGMENTS[0]!, id: `seg-${n}`, index: 0, text, language: 'tr', translation: null });
      return id;
    };
    const a = await own(1, 'u1', 'Quarterly budget of one');
    const b = await own(2, 'u2', 'Quarterly budget of two');
    const n = await own(3, null, 'Quarterly budget of nobody');
    return { c, a, b, n };
  }
  const sessionsOf = (c: Ctx, scope: SearchQuery['scope']) => c.repo.search({ scope, tokens: ['budget'], limit: 50, after: null }).rows.map((r) => r.sessionId);
  const tokensOf = (c: Ctx) => c.db.prepare('SELECT session_id AS s, scope_token AS t FROM search_docs').all().map((r) => [String(r.s), String(r.t)]);

  it('new docs carry the owner scope token (ownerless: anon)', async () => {
    const { c, a, b, n } = await scoped();
    const t = new Map(tokensOf(c).map(([s, tok]) => [s, tok] as const));
    expect(t.get(a)).toBe(scopeTokenOf('u1'));
    expect(t.get(b)).toBe(scopeTokenOf('u2'));
    expect(t.get(n)).toBe('anon');
  });

  it('a user never matches another user\'s docs, and includeOwnerless matches anon docs', async () => {
    const { c, a, b, n } = await scoped();
    expect(sessionsOf(c, { userId: 'u1', includeOwnerless: false })).toEqual([a]);
    expect(sessionsOf(c, { userId: 'u2', includeOwnerless: false })).toEqual([b]);
    expect(sessionsOf(c, { userId: 'u1', includeOwnerless: true })).toEqual([n, a]);
    expect(sessionsOf(c, { userId: null, includeOwnerless: true })).toEqual([n]);
  });

  it('the FTS expression alone (without the SQL owner filter) isolates the users', async () => {
    const { c, a, b } = await scoped();
    const ids = (userId: string) =>
      c.db
        .prepare('SELECT d.session_id AS s FROM search_fts JOIN search_docs d ON d.id = search_fts.rowid WHERE search_fts MATCH ?')
        .all(ftsSearchExpression({ userId, includeOwnerless: false }, ['budget'])!)
        .map((r) => String(r.s));
    expect(ids('u1')).toEqual([a]);
    expect(ids('u2')).toEqual([b]);
  });

  it('an empty scope returns no rows without running a query', async () => {
    const { c } = await scoped();
    const real = c.db.prepare.bind(c.db);
    let prepared = 0;
    (c.db as { prepare: unknown }).prepare = (sql: string) => {
      prepared++;
      return real(sql);
    };
    expect(sessionsOf(c, { userId: null, includeOwnerless: false })).toEqual([]);
    expect(prepared).toBe(0);
  });

  it('title docs get the owner token and index integrity holds', async () => {
    const { c, a } = await scoped();
    c.repo.setTitle(a, 'Zebra roadmap');
    const row = c.db.prepare("SELECT scope_token AS t FROM search_docs WHERE session_id = ? AND kind = 'title'").get(a);
    expect(row?.t).toBe(scopeTokenOf('u1'));
    c.db.exec("INSERT INTO search_fts(search_fts, rank) VALUES('integrity-check', 1)");
  });
});
