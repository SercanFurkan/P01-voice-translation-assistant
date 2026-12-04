import { describe, expect, it } from 'vitest';
import { FakeMeetingRepository } from './helpers/fake-meeting-repository';

const scope = { userId: 'u1', includeOwnerless: false };
const none = new Set<string>();

describe('FakeMeetingRepository', () => {
  it('scopes, orders newest first and pages with a keyset', () => {
    const r = new FakeMeetingRepository()
      .add({ sessionId: 'a', ownerId: 'u1', startedAtMs: 1000 })
      .add({ sessionId: 'b', ownerId: 'u1', startedAtMs: 3000 })
      .add({ sessionId: 'c', ownerId: 'u2', startedAtMs: 4000 })
      .add({ sessionId: 'd', ownerId: null, startedAtMs: 2000 });
    const p1 = r.listSessions({ scope, limit: 1, after: null, fromMs: null, toMs: null, language: null, loadedIds: none });
    expect(p1.items.map((i) => i.sessionId)).toEqual(['b']);
    const p2 = r.listSessions({ scope, limit: 1, after: p1.next, fromMs: null, toMs: null, language: null, loadedIds: none });
    expect(p2.items.map((i) => i.sessionId)).toEqual(['a']);
    expect(p2.next).toBeNull();
    const withOwnerless = r.listSessions({ scope: { userId: 'u1', includeOwnerless: true }, limit: 10, after: null, fromMs: null, toMs: null, language: null, loadedIds: none });
    expect(withOwnerless.items.map((i) => i.sessionId)).toEqual(['b', 'd', 'a']);
  });

  it('searches folded prefix terms and the user title', () => {
    const r = new FakeMeetingRepository().add({
      sessionId: 'a', ownerId: 'u1', startedAtMs: 1,
      docs: [{ kind: 'segment', text: "İstanbul'da toplantı", segmentId: 's1', startMs: 0 }],
    });
    expect(r.search({ scope, tokens: ['istanbul', 'toplanti'], limit: 5, after: null }).rows).toHaveLength(1);
    expect(r.search({ scope, tokens: ['ankara'], limit: 5, after: null }).rows).toHaveLength(0);
    r.setTitle('a', 'Ankara planı');
    expect(r.search({ scope, tokens: ['ankara'], limit: 5, after: null }).rows[0]).toMatchObject({ kind: 'title', sessionTitle: 'Ankara planı' });
  });

  it('delete is idempotent; expiry and ownership queries', () => {
    const r = new FakeMeetingRepository().add({ sessionId: 'a', ownerId: 'u1', startedAtMs: 0, endedAtMs: 10 });
    expect(r.expiredSessionIds(11, 10)).toEqual(['a']);
    expect(r.expiredSessionIds(10, 10)).toEqual([]);
    expect(r.sessionIdsOwnedBy('u1')).toEqual(['a']);
    expect(r.deleteSession('a')).toBe(true);
    expect(r.deleteSession('a')).toBe(false);
  });
});
