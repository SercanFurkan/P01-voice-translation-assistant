import { describe, expect, it } from 'vitest';
import {
  encodeListCursor, encodeSearchCursor, listFilterHash, parseDateParam, parseListParams, parseSearchParams, ParamError,
} from '../src/meetings/params';

const q = (s: string) => new URLSearchParams(s);
const SID = 'a1b2c3d4-0000-4000-8000-000000000001';

function fails(fn: () => unknown, name: string, secret?: string): void {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(ParamError);
    expect((e as Error).message).toContain(name);
    if (secret) expect((e as Error).message).not.toContain(secret);
    return;
  }
  throw new Error('expected ParamError');
}

describe('parseListParams', () => {
  it('defaults', () => {
    expect(parseListParams(q(''))).toEqual({ limit: 20, fromMs: null, toMs: null, language: null, after: null });
  });

  it('ignores unknown params', () => {
    expect(parseListParams(q('foo=1')).limit).toBe(20);
  });

  it.each(['1', '100'])('accepts limit %s', (v) => expect(parseListParams(q(`limit=${v}`)).limit).toBe(Number(v)));
  it.each(['0', '101', '-1', '1.5', 'abc', '', '1e2', ' 5'])('rejects limit %j', (v) => {
    fails(() => parseListParams(q(`limit=${encodeURIComponent(v)}`)), 'limit');
  });

  it('date-only from is 00:00 UTC and date-only to is the end of that day', () => {
    const p = parseListParams(q('from=2026-03-01&to=2026-03-01'));
    expect(p.fromMs).toBe(Date.UTC(2026, 2, 1));
    expect(p.toMs).toBe(Date.UTC(2026, 2, 2));
  });

  it('date-times with Z and offsets; to is exclusive and not extended', () => {
    const p = parseListParams(q('from=2026-03-01T10:00:00%2B02:00&to=2026-03-01T09:00:00Z'));
    expect(p.fromMs).toBe(Date.UTC(2026, 2, 1, 8));
    expect(p.toMs).toBe(Date.UTC(2026, 2, 1, 9));
    expect(parseListParams(q('from=2026-03-01T10:00Z')).fromMs).toBe(Date.UTC(2026, 2, 1, 10));
    expect(parseListParams(q('from=2026-03-01T10:00:00.123Z')).fromMs).toBe(Date.UTC(2026, 2, 1, 10, 0, 0, 123));
  });

  it.each(['0099-03-01', '0999-01-01', '0099-03-01T10:00Z', '2026-13-01', '2026-02-30', '2026-3-1', '2026-03-01T10:00', 'yesterday', '', '2026-03-01T25:00Z', '2026-03-01T10:00+99:00', '20260301'])(
    'rejects from=%j',
    (v) => fails(() => parseListParams(q(`from=${encodeURIComponent(v)}`)), 'from'),
  );
  it('rejects a bad to', () => fails(() => parseListParams(q('to=nope')), 'to'));

  it('rejects from >= to', () => {
    fails(() => parseListParams(q('from=2026-03-02&to=2026-03-01')), 'from');
    fails(() => parseListParams(q('from=2026-03-01T10:00:00Z&to=2026-03-01T10:00:00Z')), 'from');
    expect(() => parseListParams(q('from=2026-03-01&to=2026-03-01T00:00:01Z'))).not.toThrow();
  });

  it('language must be a supported code', () => {
    expect(parseListParams(q('language=tr')).language).toBe('tr');
    fails(() => parseListParams(q('language=xx')), 'language');
    fails(() => parseListParams(q('language=TR')), 'language');
    fails(() => parseListParams(q('language=')), 'language');
  });

  it.each(['limit', 'from', 'to', 'language', 'cursor'])('rejects %s given twice', (name) => {
    fails(() => parseListParams(q(`${name}=1&${name}=2`)), name);
  });

  describe('cursor', () => {
    const f = { fromMs: null, toMs: null, language: null } as const;

    it('round trips', () => {
      const c = { startedAtMs: 1_700_000_000_000, sessionId: SID };
      expect(parseListParams(q(`cursor=${encodeListCursor(c, f)}`)).after).toEqual(c);
    });

    it('is bound to the filters', () => {
      const c = encodeListCursor({ startedAtMs: 1, sessionId: SID }, f);
      fails(() => parseListParams(q(`cursor=${c}&language=tr`)), 'cursor');
      const withLang = encodeListCursor({ startedAtMs: 1, sessionId: SID }, { ...f, language: 'tr' });
      expect(parseListParams(q(`cursor=${withLang}&language=tr`)).after).not.toBeNull();
      expect(listFilterHash(f)).toMatch(/^[0-9a-f]{16}$/);
    });

    it('is bound to the filters, not to limit', () => {
      const c = encodeListCursor({ startedAtMs: 1, sessionId: SID }, f);
      expect(parseListParams(q(`cursor=${c}&limit=5`)).limit).toBe(5);
    });

    it.each([
      'not-base64!!',
      '',
      Buffer.from('not json').toString('base64url'),
      Buffer.from('[]').toString('base64url'),
      Buffer.from(JSON.stringify({ v: 2, k: 'list', t: 1, i: SID, f: 'x' })).toString('base64url'),
      Buffer.from(JSON.stringify({ v: 1, k: 'list', t: 'x', i: SID, f: listFilterHash(f) })).toString('base64url'),
      Buffer.from(JSON.stringify({ v: 1, k: 'list', t: 1, i: '../etc', f: listFilterHash(f) })).toString('base64url'),
    ])('rejects malformed cursor %#', (c) => fails(() => parseListParams(q(`cursor=${c}`)), 'cursor'));

    it('rejects a search cursor', () => {
      const sc = encodeSearchCursor({ startedAtMs: 1, sessionId: SID, ord: 0, docId: 1 }, ['abc']);
      fails(() => parseListParams(q(`cursor=${sc}`)), 'cursor');
    });
  });
});

describe('parseSearchParams', () => {
  it('folds q into tokens and defaults the limit', () => {
    expect(parseSearchParams(q('q=%C4%B0stanbul%20TOPLANTI'))).toEqual({ tokens: ['istanbul', 'toplanti'], limit: 20, after: null });
  });

  it('requires q', () => fails(() => parseSearchParams(q('')), 'q'));
  it.each(['', '%20%20', 'a', '!!', 'x'.repeat(201)])('rejects q %#', (v) => fails(() => parseSearchParams(q(`q=${v}`)), 'q'));
  it('does not echo q', () => fails(() => parseSearchParams(q('q=' + 'secretword'.repeat(30))), 'q', 'secretword'));

  it('limit 1..50', () => {
    expect(parseSearchParams(q('q=abc&limit=50')).limit).toBe(50);
    fails(() => parseSearchParams(q('q=abc&limit=51')), 'limit');
    fails(() => parseSearchParams(q('q=abc&limit=0')), 'limit');
  });

  it.each(['q', 'limit', 'cursor'])('rejects %s given twice', (name) => {
    fails(() => parseSearchParams(q(`q=abc&${name}=abc&${name}=def`)), name);
  });

  it('cursor round trips and is bound to the query', () => {
    const c = { startedAtMs: 5, sessionId: SID, ord: -1, docId: 9 };
    const enc = encodeSearchCursor(c, ['istanbul']);
    expect(parseSearchParams(q(`q=%C4%B0stanbul&cursor=${enc}`)).after).toEqual(c);
    expect(parseSearchParams(q(`q=ISTANBUL&cursor=${enc}`)).after).toEqual(c);
    fails(() => parseSearchParams(q(`q=ankara&cursor=${enc}`)), 'cursor');
  });

  it('rejects a list cursor and a cursor with a bad shape', () => {
    const lc = encodeListCursor({ startedAtMs: 1, sessionId: SID }, { fromMs: null, toMs: null, language: null });
    fails(() => parseSearchParams(q(`q=abc&cursor=${lc}`)), 'cursor');
    fails(() => parseSearchParams(q('q=abc&cursor=zzz')), 'cursor');
  });
});

describe('parseDateParam', () => {
  it('reports date-only', () => {
    expect(parseDateParam('2026-03-01')).toEqual({ ms: Date.UTC(2026, 2, 1), dateOnly: true });
    expect(parseDateParam('2026-03-01T00:00Z')?.dateOnly).toBe(false);
    expect(parseDateParam('2028-02-29')).not.toBeNull();
    expect(parseDateParam('2027-02-29')).toBeNull();
  });
});
