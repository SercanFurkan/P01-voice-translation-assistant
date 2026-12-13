import { describe, expect, it } from 'vitest';
import { BOOKMARK_LINK_WINDOW_MS, MAX_BOOKMARKS_PER_SESSION, MAX_BOOKMARK_NOTE_LENGTH, type TranscriptSegment } from '@p01/shared';
import { MemoryBookmarkRepository, SqliteBookmarkRepository, type BookmarkRepository } from '../src/bookmarks/repository';
import { BookmarkService, isBookmarkClientId, isBookmarkTime, linkSegments, parseBookmarkNote } from '../src/bookmarks/service';
import { openTestDatabase } from './helpers/store-backends';
import { makeTmpDir } from './helpers/tmp';

const SESSION = '7f3c9a1b-0000-4000-8000-000000000001';
const seg = (n: number, startMs: number, endMs: number): TranscriptSegment => ({
  id: `seg-${String(n).padStart(6, '0')}`,
  index: n - 1,
  text: `Line ${n}.`,
  language: 'tr',
  startMs,
  endMs,
  source: 'mic',
  translation: null,
  finalizedAt: '2026-11-20T14:03:10.000Z',
});
/** 5 s lines every 30 s: 0-5, 30-35, 60-65, 90-95. */
const SEGMENTS = [seg(1, 0, 5000), seg(2, 30_000, 35_000), seg(3, 60_000, 65_000), seg(4, 90_000, 95_000)];
const TIMELINE = { segments: SEGMENTS, limitMs: 600_000 };

const REPOSITORIES: ReadonlyArray<[string, () => BookmarkRepository]> = [
  ['memory', () => new MemoryBookmarkRepository()],
  ['sqlite', () => new SqliteBookmarkRepository(openTestDatabase(makeTmpDir('p01-bm-') + '/app.db'))],
];

describe.each(REPOSITORIES)('BookmarkService on %s', (_name, open) => {
  const make = () => {
    let now = Date.parse('2026-11-20T14:10:00.000Z');
    let n = 0;
    const service = new BookmarkService(open(), () => now, () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`);
    return { service, tick: (ms: number) => void (now += ms) };
  };
  const mark = (service: BookmarkService, clientId: string, atMs: number, note: string | null = null) => service.create(SESSION, TIMELINE, { clientId, atMs, note });

  it('creates a bookmark linked to the final segments within 10 s of its time', () => {
    const { service } = make();
    // 40 s: segment 2 (30-35 s) is inside, segment 3 (60 s) is 20 s away
    const r = mark(service, 'a', 40_000, 'Pricing');
    expect(r).toMatchObject({ ok: true, created: true, bookmark: { clientId: 'a', atMs: 40_000, note: 'Pricing', segmentIds: ['seg-000002'], sessionId: SESSION, createdAt: '2026-11-20T14:10:00.000Z' } });
    expect(service.get(SESSION, (r as { bookmark: { id: string } }).bookmark.id)).toEqual((r as { bookmark: unknown }).bookmark);
  });

  it('the link window is 10 s on both sides and inclusive', () => {
    expect(BOOKMARK_LINK_WINDOW_MS).toBe(10_000);
    expect(linkSegments(15_000, SEGMENTS)).toEqual(['seg-000001']); // line 1 ends at 5 s = 15 s - 10 s
    expect(linkSegments(15_001, SEGMENTS)).toEqual([]);
    expect(linkSegments(20_000, SEGMENTS)).toEqual(['seg-000002']); // line 2 starts at 30 s = 20 s + 10 s
    expect(linkSegments(19_999, SEGMENTS)).toEqual([]);
    expect(linkSegments(32_000, SEGMENTS)).toEqual(['seg-000002']);
    expect(linkSegments(0, [])).toEqual([]);
  });

  it('a repeated clientId returns the stored bookmark: nothing new, not counted, not rate limited', () => {
    const { service } = make();
    const first = mark(service, 'same', 40_000, 'one');
    const again = mark(service, 'same', 50_000, 'other values are ignored');
    expect(again).toMatchObject({ ok: true, created: false });
    expect((again as { bookmark: unknown }).bookmark).toEqual((first as { bookmark: unknown }).bookmark);
    expect(service.list(SESSION)).toHaveLength(1);
    // even beyond the meeting (it is not validated again)
    expect(mark(service, 'same', 10_000_000)).toMatchObject({ ok: true, created: false });
  });

  it('the same clientId in another session is a different bookmark', () => {
    const { service, tick } = make();
    mark(service, 'a', 1000);
    tick(1500);
    const other = service.create('7f3c9a1b-0000-4000-8000-000000000002', TIMELINE, { clientId: 'a', atMs: 1000, note: null });
    expect(other).toMatchObject({ ok: true, created: true });
  });

  it('at most one NEW bookmark per second (retryable), then it works again', () => {
    const { service, tick } = make();
    expect(mark(service, 'a', 1000)).toMatchObject({ ok: true });
    tick(999);
    expect(mark(service, 'b', 2000)).toMatchObject({ ok: false, code: 'RATE_LIMITED', retryable: true });
    tick(1);
    expect(mark(service, 'b', 2000)).toMatchObject({ ok: true });
    expect(service.list(SESSION)).toHaveLength(2);
  });

  it('the 101st bookmark is RATE_LIMITED and not retryable', () => {
    const { service, tick } = make();
    for (let i = 0; i < MAX_BOOKMARKS_PER_SESSION; i++) {
      tick(1000);
      expect(mark(service, `c${i}`, i * 100)).toMatchObject({ ok: true });
    }
    tick(1000);
    expect(mark(service, 'one-too-many', 5)).toMatchObject({ ok: false, code: 'RATE_LIMITED', retryable: false });
    // a repeat of an existing one still answers
    expect(mark(service, 'c0', 0)).toMatchObject({ ok: true, created: false });
  });

  it('atMs beyond the timeline is INVALID_MESSAGE; the last allowed value works', () => {
    const { service, tick } = make();
    expect(mark(service, 'a', TIMELINE.limitMs + 1)).toMatchObject({ ok: false, code: 'INVALID_MESSAGE' });
    expect(service.list(SESSION)).toHaveLength(0);
    tick(1000);
    expect(mark(service, 'b', TIMELINE.limitMs)).toMatchObject({ ok: true });
  });

  it('update changes the note, and a new time links the segments again', () => {
    const { service } = make();
    const created = mark(service, 'a', 40_000, 'old') as { bookmark: { id: string } };
    const id = created.bookmark.id;
    expect(service.update(SESSION, id, TIMELINE, { note: 'new' })).toMatchObject({ ok: true, bookmark: { note: 'new', atMs: 40_000, segmentIds: ['seg-000002'] } });
    expect(service.update(SESSION, id, TIMELINE, { note: null })).toMatchObject({ ok: true, bookmark: { note: null } });
    expect(service.update(SESSION, id, TIMELINE, { atMs: 62_000 })).toMatchObject({ ok: true, bookmark: { atMs: 62_000, segmentIds: ['seg-000003'], note: null } });
    expect(service.update(SESSION, id, TIMELINE, { atMs: TIMELINE.limitMs + 1 })).toMatchObject({ ok: false, code: 'INVALID_MESSAGE' });
    expect(service.get(SESSION, id)).toMatchObject({ atMs: 62_000 });
    expect(service.update(SESSION, 'missing', TIMELINE, { note: 'x' })).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect(service.update('7f3c9a1b-0000-4000-8000-000000000002', id, TIMELINE, { note: 'x' })).toMatchObject({ ok: false, code: 'NOT_FOUND' });
  });

  it('list is sorted by time; delete removes one and only from its own session', () => {
    const { service, tick } = make();
    const ids = [60_000, 10_000, 30_000].map((atMs, i) => {
      tick(1000);
      return (mark(service, `c${i}`, atMs) as { bookmark: { id: string } }).bookmark.id;
    });
    expect(service.list(SESSION).map((b) => b.atMs)).toEqual([10_000, 30_000, 60_000]);
    expect(service.delete('7f3c9a1b-0000-4000-8000-000000000002', ids[0]!)).toBe(false);
    expect(service.delete(SESSION, ids[0]!)).toBe(true);
    expect(service.delete(SESSION, ids[0]!)).toBe(false);
    expect(service.list(SESSION).map((b) => b.atMs)).toEqual([10_000, 30_000]);
    expect(service.deleteSession(SESSION)).toBe(2);
    expect(service.list(SESSION)).toEqual([]);
  });

  it('a late final segment is linked to the bookmarks near it, once, in transcript order', () => {
    const { service, tick } = make();
    const early = [seg(1, 0, 5000)];
    const a = service.create(SESSION, { segments: early, limitMs: 600_000 }, { clientId: 'a', atMs: 40_000, note: null }) as { bookmark: { id: string; segmentIds: string[] } };
    tick(1000);
    service.create(SESSION, { segments: early, limitMs: 600_000 }, { clientId: 'far', atMs: 300_000, note: null });
    expect(a.bookmark.segmentIds).toEqual([]);
    const changed = service.linkLate(SESSION, seg(2, 30_000, 35_000));
    expect(changed.map((b) => [b.clientId, b.segmentIds])).toEqual([['a', ['seg-000002']]]);
    expect(service.get(SESSION, a.bookmark.id)!.segmentIds).toEqual(['seg-000002']);
    expect(service.linkLate(SESSION, seg(2, 30_000, 35_000))).toEqual([]); // already linked
    expect(service.linkLate(SESSION, seg(3, 60_000, 65_000))).toEqual([]); // 20 s away
  });
});

describe('bookmark input checks', () => {
  it('clientId: 1 to 64 characters of A-Z a-z 0-9 _ -', () => {
    for (const ok of ['a', 'A-b_9', 'x'.repeat(64)]) expect(isBookmarkClientId(ok)).toBe(true);
    for (const bad of ['', 'x'.repeat(65), 'a b', 'a/b', 'ä', 'a.b', 5, null, undefined, '\n']) expect(isBookmarkClientId(bad)).toBe(false);
  });

  it('atMs: an integer >= 0', () => {
    for (const ok of [0, 1, 3_600_000]) expect(isBookmarkTime(ok)).toBe(true);
    for (const bad of [-1, 1.5, NaN, Infinity, '5', null, undefined]) expect(isBookmarkTime(bad)).toBe(false);
  });

  it('note: absent, null and blank mean none; one line up to 200 characters otherwise', () => {
    for (const none of [undefined, null, '', '   ']) expect(parseBookmarkNote(none)).toEqual({ ok: true, value: null });
    expect(parseBookmarkNote('  Ask   finance  ')).toEqual({ ok: true, value: 'Ask finance' });
    expect(parseBookmarkNote('ı'.repeat(MAX_BOOKMARK_NOTE_LENGTH))).toMatchObject({ ok: true });
    expect(parseBookmarkNote('😀'.repeat(MAX_BOOKMARK_NOTE_LENGTH))).toMatchObject({ ok: true }); // code points, not UTF-16 units
    for (const bad of ['x'.repeat(MAX_BOOKMARK_NOTE_LENGTH + 1), 'a\nb', 'a\u0007b', 'a‮b', 'a​b', 5, {}, ['a']]) {
      expect(parseBookmarkNote(bad).ok).toBe(false);
    }
  });

  it('error messages never echo the note', () => {
    const r = parseBookmarkNote('secret-note\u0007');
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain('secret');
  });
});
