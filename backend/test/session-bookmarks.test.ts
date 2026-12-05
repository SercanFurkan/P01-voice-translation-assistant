import { describe, expect, it } from 'vitest';
import { BOOKMARK_DEFAULT_LEAD_MS, type Bookmark, type MeetingNotes, type ServerMessageV3 } from '@p01/shared';
import { MemoryBookmarkRepository } from '../src/bookmarks/repository';
import { BookmarkService } from '../src/bookmarks/service';
import { createLogger } from '../src/log';
import { toV2 } from '../src/ws/v2-projection';
import { openHarness, tick, type Harness } from './helpers/fakes';

/** A bookmark service whose clock the test moves. */
function service() {
  let now = Date.parse('2026-11-20T14:10:00.000Z');
  let n = 0;
  const svc = new BookmarkService(new MemoryBookmarkRepository(), () => now, () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`);
  return { svc, advance: (ms: number) => void (now += ms) };
}

const audio = (h: Harness, ms: number) => h.session.writeAudio(new Uint8Array(ms * 32));
const added = (h: Harness): Bookmark[] => h.sink.ofType('moment.added').map((m) => m.moment);
const ok = (r: ReturnType<Harness['session']['markBookmark']>): Bookmark => {
  if (!r.ok) throw new Error(r.message);
  return r.bookmark;
};

describe('bookmarks in a running session', () => {
  it('default time = audio received - 5 s (min 0); the answer is moment.added; segments within 10 s are linked', async () => {
    const { svc, advance } = service();
    const h = await openHarness({ bookmarks: svc });
    audio(h, 3000);
    expect(ok(h.session.markBookmark({ clientId: 'a', note: null })).atMs).toBe(0); // 3000 - 5000 < 0
    advance(1000);
    audio(h, 37_000); // 40 s received
    h.stt.current.final('Fiyat konuşuldu.', 'tr', 31_000, 34_000);
    await tick();
    h.sink.clear();
    const second = ok(h.session.markBookmark({ clientId: 'b', note: 'Pricing' }));
    expect(BOOKMARK_DEFAULT_LEAD_MS).toBe(5000);
    expect(second).toMatchObject({ atMs: 35_000, note: 'Pricing', segmentIds: ['seg-000001'] });
    expect(added(h)).toEqual([second]);
  });

  it('a repeated clientId answers with moment.added again and creates nothing', async () => {
    const { svc } = service();
    const h = await openHarness({ bookmarks: svc });
    audio(h, 20_000);
    const first = ok(h.session.markBookmark({ clientId: 'same', atMs: 5000, note: 'x' }));
    const again = ok(h.session.markBookmark({ clientId: 'same', atMs: 9000, note: 'y' }));
    expect(again).toEqual(first);
    expect(added(h)).toEqual([first, first]);
    expect(h.session.listBookmarks()).toHaveLength(1);
  });

  it('atMs later than the audio received is INVALID_MESSAGE; exactly the audio received is fine', async () => {
    const { svc } = service();
    const h = await openHarness({ bookmarks: svc });
    audio(h, 10_000);
    expect(h.session.markBookmark({ clientId: 'a', atMs: 10_001, note: null })).toMatchObject({ ok: false, code: 'INVALID_MESSAGE' });
    expect(h.sink.ofType('moment.added')).toHaveLength(0);
    expect(h.session.markBookmark({ clientId: 'a', atMs: 10_000, note: null }).ok).toBe(true);
  });

  it('1 new bookmark per second: RATE_LIMITED (retryable), nothing is sent', async () => {
    const { svc, advance } = service();
    const h = await openHarness({ bookmarks: svc });
    audio(h, 20_000);
    expect(h.session.markBookmark({ clientId: 'a', atMs: 1000, note: null }).ok).toBe(true);
    expect(h.session.markBookmark({ clientId: 'b', atMs: 2000, note: null })).toMatchObject({ ok: false, code: 'RATE_LIMITED', retryable: true });
    expect(h.sink.ofType('moment.added')).toHaveLength(1);
    advance(1000);
    expect(h.session.markBookmark({ clientId: 'b', atMs: 2000, note: null }).ok).toBe(true);
  });

  it('a final segment that arrives later and sits near a bookmark links to it and re-sends moment.added', async () => {
    const { svc } = service();
    const h = await openHarness({ bookmarks: svc });
    audio(h, 40_000);
    const mark = ok(h.session.markBookmark({ clientId: 'a', atMs: 30_000, note: null }));
    expect(mark.segmentIds).toEqual([]);
    h.sink.clear();
    h.stt.current.final('Hemen sonra.', 'tr', 33_000, 36_000);
    await tick();
    expect(added(h)).toEqual([{ ...mark, segmentIds: ['seg-000001'] }]);
    // one 25 s away does not touch it
    h.sink.clear();
    h.stt.current.final('Çok sonra.', 'tr', 60_000, 62_000);
    await tick();
    expect(added(h)).toEqual([]);
    expect(h.session.listBookmarks()[0]!.segmentIds).toEqual(['seg-000001']);
  });

  it('update and delete; update pushes moment.added, delete pushes nothing', async () => {
    const { svc, advance } = service();
    const h = await openHarness({ bookmarks: svc });
    audio(h, 40_000);
    const a = ok(h.session.markBookmark({ clientId: 'a', atMs: 5000, note: 'old' }));
    advance(1000);
    h.sink.clear();
    const changed = h.session.updateBookmark(a.id, { note: 'new' });
    expect(ok(changed)).toMatchObject({ id: a.id, note: 'new' });
    expect(added(h)).toHaveLength(1);
    expect(h.session.updateBookmark('missing', { note: 'x' })).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    h.sink.clear();
    expect(h.session.deleteBookmark(a.id)).toBe(true);
    expect(h.session.deleteBookmark(a.id)).toBe(false);
    expect(h.sink.ofType('moment.added')).toHaveLength(0);
    expect(h.session.listBookmarks()).toEqual([]);
  });

  it('after the meeting atMs is required and limited by the duration', async () => {
    const { svc } = service();
    const h = await openHarness({ bookmarks: svc });
    audio(h, 5000);
    await h.session.end('user');
    await h.session.settled();
    expect(h.session.markBookmark({ clientId: 'a', note: null })).toMatchObject({ ok: false, code: 'INVALID_MESSAGE', message: 'atMs is required after the meeting.' });
    const duration = h.session.view().durationMs;
    expect(h.session.markBookmark({ clientId: 'a', atMs: duration + 1, note: null })).toMatchObject({ ok: false, code: 'INVALID_MESSAGE' });
    expect(h.session.markBookmark({ clientId: 'a', atMs: duration, note: null }).ok).toBe(true);
  });
});

describe('bookmarks and the snapshot', () => {
  it('session.snapshot carries them only when there are some', async () => {
    const { svc } = service();
    const h = await openHarness({ bookmarks: svc });
    h.session.detach();
    h.session.attach(h.sink);
    expect(h.sink.ofType('session.snapshot')[0]).not.toHaveProperty('bookmarks');
    h.sink.clear();
    audio(h, 20_000);
    const mark = ok(h.session.markBookmark({ clientId: 'a', atMs: 4000, note: 'n' }));
    h.session.detach();
    h.session.attach(h.sink);
    expect(h.sink.ofType('session.snapshot')[0]!.bookmarks).toEqual([mark]);
  });
});

describe('bookmarks and protocol v2', () => {
  it('moment.added does not exist for a v2 client; the snapshot loses the bookmarks', async () => {
    const { svc } = service();
    const h = await openHarness({ bookmarks: svc });
    audio(h, 20_000);
    ok(h.session.markBookmark({ clientId: 'a', atMs: 4000, note: 'n' }));
    const mark = h.sink.ofType('moment.added')[0]!;
    expect(toV2(mark as ServerMessageV3)).toBeNull();
    h.session.detach();
    h.sink.clear();
    h.session.attach(h.sink);
    const snapshot = h.sink.ofType('session.snapshot')[0]!;
    expect(snapshot.bookmarks).toHaveLength(1);
    expect(toV2(snapshot as ServerMessageV3)).not.toHaveProperty('bookmarks');
  });
});

describe('bookmarks in the notes calls', () => {
  it('final notes get the bookmarks (at call time), live notes too; none = no key', async () => {
    const { svc } = service();
    const h = await openHarness({ bookmarks: svc, notesLanguages: ['tr'] });
    audio(h, 20_000);
    h.stt.current.final('Merhaba dünya.', 'tr', 0, 4000);
    await tick();
    h.translator.calls[0]?.succeed();
    const mark = ok(h.session.markBookmark({ clientId: 'a', atMs: 3000, note: 'Greeting' }));
    await h.session.end('user');
    await h.session.settled();
    expect(h.notes.calls[0]!.bookmarks).toEqual([{ ...mark, segmentIds: ['seg-000001'] }]);

    const plain = await openHarness({ notesLanguages: ['tr'] });
    plain.stt.current.final('Merhaba dünya.', 'tr', 0, 4000);
    await tick();
    plain.translator.calls[0]?.succeed();
    await plain.session.end('user');
    await plain.session.settled();
    expect('bookmarks' in plain.notes.calls[0]!).toBe(false);
  });

  it('a bookmark added after the notes were written is in the next regeneration', async () => {
    const { svc } = service();
    const h = await openHarness({ bookmarks: svc, notesLanguages: ['tr'] });
    audio(h, 20_000);
    h.stt.current.final('Merhaba dünya.', 'tr', 0, 4000);
    await tick();
    h.translator.calls[0]?.succeed();
    await h.session.end('user');
    await h.session.settled();
    expect('bookmarks' in h.notes.calls[0]!).toBe(false);
    const duration = h.session.view().durationMs;
    ok(h.session.markBookmark({ clientId: 'late', atMs: Math.min(1000, duration), note: 'after' }));
    h.session.regenerateNotes();
    await h.session.settled();
    expect(h.notes.calls.at(-1)!.bookmarks).toHaveLength(1);
  });

  it('with the mock notes generator the final notes have exactly one bookmark moment per bookmark (end to end through the coordinator)', async () => {
    const { MockNotesGenerator } = await import('@p01/speech');
    const { FakeNotesGenerator } = await import('./helpers/fake-services');
    const gen = new FakeNotesGenerator();
    const mock = new MockNotesGenerator();
    gen.impl = (req, options) => mock.generate(req, options);
    const { svc, advance } = service();
    const h = await openHarness({ bookmarks: svc, notes: gen, notesLanguages: ['tr'] });
    audio(h, 40_000);
    h.stt.current.final('Merhaba dünya.', 'tr', 0, 4000);
    await tick();
    h.translator.calls[0]?.succeed();
    ok(h.session.markBookmark({ clientId: 'a', atMs: 3000, note: 'one' }));
    advance(1000);
    ok(h.session.markBookmark({ clientId: 'b', atMs: 30_000, note: null }));
    await h.session.end('user');
    await h.session.settled();
    const notes = h.session.view().finalNotes[0] as MeetingNotes;
    expect(notes.moments!.filter((m) => m.kind === 'bookmark').map((m) => m.text)).toEqual(['one', 'Merhaba dünya.']);
  });
});

describe('bookmark notes are never logged at info or above', () => {
  it('a meeting with bookmarks, notes and an edit leaves the note text out of the log', async () => {
    const lines: string[] = [];
    const { svc, advance } = service();
    const h = await openHarness({ bookmarks: svc, log: createLogger({ level: 'info', sink: (l) => lines.push(l) }), notesLanguages: ['tr'] });
    audio(h, 20_000);
    h.stt.current.final('Merhaba dünya.', 'tr', 0, 4000);
    await tick();
    h.translator.calls[0]?.succeed();
    const mark = ok(h.session.markBookmark({ clientId: 'a', atMs: 3000, note: 'zorbatron-secret-note' }));
    advance(1000);
    h.session.updateBookmark(mark.id, { note: 'zorbatron-edited' });
    h.session.markBookmark({ clientId: 'bad', atMs: 999_999, note: 'zorbatron-rejected' });
    await h.session.end('user');
    await h.session.settled();
    h.session.regenerateNotes();
    await h.session.settled();
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join('\n')).not.toContain('zorbatron');
  });
});
