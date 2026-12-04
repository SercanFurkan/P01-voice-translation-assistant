import { cp, mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AppHandle } from '@p01/backend';
import type { ApiErrorResponse, SearchHit, SearchResponse, SessionListResponse } from '@p01/shared';
import { describe, expect, it } from 'vitest';
import { api, boot, runMeeting, signup } from './meeting-harness';

const V2_FIXTURE = 'cccccccc-0000-4000-8000-000000000001';
const FIXTURES = fileURLToPath(new URL('../fixtures/legacy-v2/', import.meta.url));

const list = async (app: AppHandle, query = '', cookie?: string) => {
  const response = await api(app, `/api/sessions${query}`, { ...(cookie ? { cookie } : {}) });
  expect(response.status).toBe(200);
  return await response.json() as SessionListResponse;
};
const search = async (app: AppHandle, q: string, cookie?: string, extra = '') => {
  const response = await api(app, `/api/sessions/search?q=${encodeURIComponent(q)}${extra}`, { ...(cookie ? { cookie } : {}) });
  expect(response.status, `q=${q}`).toBe(200);
  return await response.json() as SearchResponse;
};
const ids = (page: SessionListResponse) => page.items.map((item) => item.sessionId);
const hitSessions = (page: SearchResponse) => [...new Set(page.items.map((hit) => hit.sessionId))];
const rename = (app: AppHandle, id: string, title: string | null, cookie?: string) =>
  api(app, `/api/sessions/${id}`, { method: 'PATCH', body: { title }, ...(cookie ? { cookie } : {}) });

describe.each(['true', 'false'])('ownership (AUTH_REQUIRED=%s)', (authRequired) => {
  it('shows each user only their own meetings (plus ownerless ones when auth is not required)', async () => {
    const { app } = await boot({ env: { AUTH_REQUIRED: authRequired } });
    const ana = await signup(app, 'Ana', 'ana@example.com');
    const ben = await signup(app, 'Ben', 'ben@example.com');
    const anaMeeting = (await runMeeting(app, { cookie: ana.cookie })).sessionId;
    const benMeeting = (await runMeeting(app, { cookie: ben.cookie })).sessionId;
    const ownerless = authRequired === 'false' ? (await runMeeting(app)).sessionId : null;
    const extra = ownerless ? [ownerless] : [];

    expect(ids(await list(app, '', ana.cookie)).sort()).toEqual([anaMeeting, ...extra].sort());
    expect(ids(await list(app, '', ben.cookie)).sort()).toEqual([benMeeting, ...extra].sort());

    // Search honours the same scope: both texts are identical mock sentences, so only the session ids tell them apart.
    expect(hitSessions(await search(app, 'Herkese', ana.cookie)).sort()).toEqual([anaMeeting, ...extra].sort());
    expect(hitSessions(await search(app, 'Herkese', ben.cookie)).sort()).toEqual([benMeeting, ...extra].sort());

    if (authRequired === 'true') {
      expect((await api(app, '/api/sessions')).status).toBe(401);
      expect((await api(app, '/api/sessions/search?q=herkese')).status).toBe(401);
    } else {
      expect(ids(await list(app))).toEqual([ownerless]);
    }
  }, 30_000);

  it('never finds another user\'s text or title, and a foreign id is 404 for rename', async () => {
    const { app } = await boot({ env: { AUTH_REQUIRED: authRequired } });
    const ana = await signup(app, 'Ana', 'ana@example.com');
    const ben = await signup(app, 'Ben', 'ben@example.com');
    const secret = (await runMeeting(app, { cookie: ana.cookie })).sessionId;
    expect((await rename(app, secret, 'Gizli proje planı', ana.cookie)).status).toBe(200);

    expect((await search(app, 'gizli proje', ana.cookie)).items.map((hit) => hit.kind)).toEqual(['title']);
    for (const q of ['gizli proje', 'Herkese günaydın', 'decision']) {
      expect((await search(app, q, ben.cookie)).items, q).toEqual([]);
    }
    expect((await rename(app, secret, 'hacked', ben.cookie)).status).toBe(404);
    expect((await rename(app, secret, 'hacked')).status).toBe(authRequired === 'true' ? 401 : 404);
    expect((await list(app, '', ana.cookie)).items[0]?.title).toBe('Gizli proje planı');
  }, 30_000);
});

describe('pagination', () => {
  it('limit=1 pages are stable while another meeting is created between pages', async () => {
    const { app } = await boot();
    const created: string[] = [];
    for (let i = 0; i < 3; i++) created.push((await runMeeting(app)).sessionId);
    const newestFirst = [...created].reverse();

    const page1 = await list(app, '?limit=1');
    expect(ids(page1)).toEqual([newestFirst[0]]);
    expect(page1.nextCursor).toBeTruthy();

    const latecomer = (await runMeeting(app)).sessionId;

    const page2 = await list(app, `?limit=1&cursor=${page1.nextCursor}`);
    expect(ids(page2)).toEqual([newestFirst[1]]);
    const page3 = await list(app, `?limit=1&cursor=${page2.nextCursor}`);
    expect(ids(page3)).toEqual([newestFirst[2]]);
    expect(page3.nextCursor).toBeNull();
    expect([...ids(page1), ...ids(page2), ...ids(page3)]).not.toContain(latecomer);
    expect(ids(await list(app))).toEqual([latecomer, ...newestFirst]);
  }, 30_000);

  it('search pages by limit=1 without duplicates or gaps', async () => {
    const { app } = await boot();
    for (let i = 0; i < 2; i++) await runMeeting(app, { sentences: 2 });
    const all = await search(app, 'Mock', undefined, '&limit=50');
    expect(all.items.length).toBeGreaterThanOrEqual(4);
    const keys: string[] = [];
    let cursor: string | null = null;
    for (let guard = 0; guard < 100; guard++) {
      const page: SearchResponse = await search(app, 'Mock', undefined, `&limit=1${cursor ? `&cursor=${cursor}` : ''}`);
      expect(page.items.length).toBeLessThanOrEqual(1);
      keys.push(...page.items.map((hit) => JSON.stringify([hit.sessionId, hit.kind, hit.segmentId, hit.notesField, hit.snippet])));
      cursor = page.nextCursor;
      if (!cursor) break;
    }
    expect(keys).toEqual(all.items.map((hit) => JSON.stringify([hit.sessionId, hit.kind, hit.segmentId, hit.notesField, hit.snippet])));
    expect(new Set(keys).size).toBe(keys.length);
  }, 30_000);
});

describe('bad parameters answer 400', () => {
  it.each([
    ['limit=0'], ['limit=101'], ['limit=abc'], ['limit=-1'], ['limit=1.5'], ['limit='], ['limit=1&limit=2'],
    ['from=yesterday'], ['to=2026-13-01'], ['from=2026-02-30'], ['from=2026-05-02&to=2026-05-01'],
    ['from=2026-05-01T10:00:00'], ['language=xx'], ['language=TR'], ['language=tr&language=en'],
    ['cursor=%%%'], ['cursor=bm90LWEtY3Vyc29y'], ['cursor='],
  ])('GET /api/sessions?%s', async (query) => {
    const { app } = await boot();
    const response = await api(app, `/api/sessions?${query}`);
    expect(response.status).toBe(400);
    expect(((await response.json()) as ApiErrorResponse).error.code).toBe('INVALID_MESSAGE');
  });

  it.each([
    [''], ['q='], ['q=%20%20'], ['q=a'], ['q=%21%3F'], [`q=${'x'.repeat(201)}`], ['q=ab&limit=0'], ['q=ab&limit=51'],
    ['q=ab&limit=x'], ['q=ab&q=cd'], ['q=ab&cursor=%%%'], ['q=ab&cursor=bm90LWEtY3Vyc29y'],
  ])('GET /api/sessions/search?%s', async (query) => {
    const { app } = await boot();
    const response = await api(app, `/api/sessions/search?${query}`);
    expect(response.status).toBe(400);
    expect(((await response.json()) as ApiErrorResponse).error.code).toBe('INVALID_MESSAGE');
  });

  it('rejects a list cursor reused with other filters and a search cursor reused with another query', async () => {
    const { app } = await boot();
    await runMeeting(app);
    await runMeeting(app);
    const page = await list(app, '?limit=1');
    expect((await api(app, `/api/sessions?limit=1&language=tr&cursor=${page.nextCursor}`)).status).toBe(400);
    const hits = await search(app, 'Mock', undefined, '&limit=1');
    expect(hits.nextCursor).toBeTruthy();
    expect((await api(app, `/api/sessions/search?q=Herkese&limit=1&cursor=${hits.nextCursor}`)).status).toBe(400);
    expect((await api(app, `/api/sessions?cursor=${hits.nextCursor}`)).status).toBe(400);
  }, 30_000);

  it('filters by date and language', async () => {
    const { app } = await boot();
    const id = (await runMeeting(app)).sessionId;
    const today = new Date().toISOString().slice(0, 10);
    expect(ids(await list(app, `?from=${today}`))).toEqual([id]);
    expect(ids(await list(app, `?to=${today}`))).toEqual([id]); // date-only `to` is inclusive of that day
    expect(ids(await list(app, '?to=2020-01-01'))).toEqual([]);
    expect(ids(await list(app, '?from=2999-01-01'))).toEqual([]);
    expect(ids(await list(app, '?language=en'))).toEqual([id]);
    expect(ids(await list(app, '?language=tr'))).toEqual([id]);
    expect(ids(await list(app, '?language=ar'))).toEqual([]);
  });
});

describe('search', () => {
  async function seeded() {
    const dataDir = await mkdtemp(join(tmpdir(), 'p01-search-'));
    await mkdir(join(dataDir, 'sessions'), { recursive: true });
    await cp(FIXTURES, join(dataDir, 'sessions'), { recursive: true });
    const { app } = await boot({ dataDir });
    const { sessionId } = await runMeeting(app, { sentences: 2 });
    return { app, live: sessionId };
  }

  it('folds Turkish dotted/dotless I, diacritics and case in both directions', async () => {
    const { app } = await seeded();
    for (const q of ['İstanbul', 'istanbul', 'ISTANBUL', 'İSTANBUL', 'Istanbul', 'istan']) {
      const page = await search(app, q);
      expect(hitSessions(page), q).toEqual([V2_FIXTURE]);
      const segment = page.items.find((hit) => hit.kind === 'segment' && hit.segmentId === 'seg-000001');
      expect(segment, q).toMatchObject({ language: 'tr', segmentId: 'seg-000001' });
      expect(segment!.snippet).toContain('İstanbul');
      expect(segment!.highlights.length).toBeGreaterThan(0);
    }
    for (const q of ['ILIK', 'ılık', 'ilik', 'ILIK.', 'Ilık']) {
      expect(hitSessions(await search(app, q)), q).toEqual([V2_FIXTURE]);
    }
    // Turkish suffixes match the stem; letters without diacritics find letters with them.
    expect(hitSessions(await search(app, 'bütçe onayı'))).toEqual([V2_FIXTURE]);
    expect(hitSessions(await search(app, 'BUTCE onayi'))).toEqual([V2_FIXTURE]);
    expect(hitSessions(await search(app, 'günaydın')).length).toBe(1);
    expect(hitSessions(await search(app, 'GUNAYDIN')).length).toBe(1);
  }, 30_000);

  it('finds Arabic titles with and without harakat', async () => {
    const { app, live } = await seeded();
    expect((await rename(app, live, 'مَرْحَبًا بالعالم')).status).toBe(200);
    for (const q of ['مرحبا', 'مَرْحَبًا', 'بالعالم']) {
      const page = await search(app, q);
      expect(page.items, q).toMatchObject([{ sessionId: live, kind: 'title', segmentId: null }]);
    }
  });

  it('finds translations (kind translation) and notes items (kind notes with its field)', async () => {
    const { app, live } = await seeded();
    const translation = await search(app, 'en Herkese');
    expect(translation.items.some((hit) => hit.sessionId === live && hit.kind === 'translation' && hit.language === 'en')).toBe(true);
    expect(translation.items.find((hit) => hit.kind === 'translation')!.snippet).toMatch(/^\[en\]/);

    const decision = await search(app, 'mock decision');
    expect(decision.items.filter((hit) => hit.kind === 'notes').map((hit) => hit.notesField)).toContain('decision');
    expect(decision.items.every((hit) => hit.sessionId === live || hit.sessionId === V2_FIXTURE)).toBe(true);
    const action = await search(app, 'follow up mock owner');
    expect(action.items.map((hit) => hit.notesField)).toContain('actionItem');
    // The seeded legacy notes are indexed too.
    expect(await search(app, 'Bütçe dosyasını gönder')).toMatchObject({ items: [{ sessionId: V2_FIXTURE, kind: 'notes', notesField: 'actionItem' }] });
  }, 30_000);

  it('finds a meeting by its new title after PATCH and stops finding the old one', async () => {
    const { app, live } = await seeded();
    expect((await search(app, 'Haftalık değerlendirme')).items).toEqual([]);
    expect((await rename(app, live, 'Haftalık değerlendirme')).status).toBe(200);
    expect((await search(app, 'haftalik degerlendirme')).items).toMatchObject([{ sessionId: live, kind: 'title', sessionTitle: 'Haftalık değerlendirme' }]);
    expect((await rename(app, live, 'Aylık özet')).status).toBe(200);
    expect((await search(app, 'Haftalık değerlendirme')).items).toEqual([]);
    expect(hitSessions(await search(app, 'aylik ozet'))).toEqual([live]);
    expect((await rename(app, live, null)).status).toBe(200);
    expect((await search(app, 'aylik ozet')).items).toEqual([]);
    expect((await list(app)).items.find((item) => item.sessionId === live)).toMatchObject({ customTitle: false, title: 'Mock notes' });
  }, 30_000);

  it('answers an empty page with no cursor when nothing matches, and handles query syntax as plain words', async () => {
    const { app } = await seeded();
    expect(await search(app, 'zzyzxqq')).toEqual({ items: [], nextCursor: null });
    for (const q of ['"quoted', 'foo* AND bar', 'NEAR(a b)', "istanbul'da", 'a OR b -c', 'col:umn']) {
      const response = await api(app, `/api/sessions/search?q=${encodeURIComponent(q)}`);
      expect(response.status, q).toBe(200);
    }
  });
});

describe('titles', () => {
  it('validates PATCH bodies', async () => {
    const { app } = await boot();
    const id = (await runMeeting(app)).sessionId;
    for (const body of [{}, { title: 5 }, { title: 'x', extra: 1 }, { title: '   ' }, { title: 'y'.repeat(500) }, []]) {
      expect((await api(app, `/api/sessions/${id}`, { method: 'PATCH', body })).status, JSON.stringify(body).slice(0, 40)).toBe(400);
    }
    const ok = await rename(app, id, '  Spaced   title  ');
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ sessionId: id, customTitle: true });
  });
});

export type { SearchHit };
