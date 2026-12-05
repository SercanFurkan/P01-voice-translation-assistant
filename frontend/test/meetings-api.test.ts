import { describe, expect, it, vi } from 'vitest';
import { HttpMeetingsApi, MeetingsApiError } from '../src/meetings/meetings-api';
import { splitSnippet } from '../src/meetings/highlight';

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}
const err = (code: string, message = 'x') => ({ error: { code, message, retryable: false } });

function api(respond: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => respond(url, init));
  return { client: new HttpMeetingsApi({ fetchImpl }), fetchImpl };
}

describe('HttpMeetingsApi', () => {
  it('builds the list query from the filters and the cursor', async () => {
    const { client, fetchImpl } = api(() => json(200, { items: [], nextCursor: null }));
    await client.list({ cursor: 'abc', limit: 20, from: '2026-01-01', to: '2026-01-31', language: 'tr' });
    const [url] = fetchImpl.mock.calls[0]!;
    expect(url).toBe('/api/sessions?cursor=abc&limit=20&from=2026-01-01&to=2026-01-31&language=tr');
  });

  it('sends no query string when nothing is set', async () => {
    const { client, fetchImpl } = api(() => json(200, { items: [], nextCursor: null }));
    await client.list({});
    expect(fetchImpl.mock.calls[0]![0]).toBe('/api/sessions');
  });

  it('url-encodes the search text', async () => {
    const { client, fetchImpl } = api(() => json(200, { items: [], nextCursor: null }));
    await client.search({ q: 'İstanbul & co', cursor: 'n' });
    expect(fetchImpl.mock.calls[0]![0]).toBe(`/api/sessions/search?q=%C4%B0stanbul+%26+co&cursor=n`);
  });

  it('renames with a JSON body, and null clears the title', async () => {
    const { client, fetchImpl } = api(() => json(200, { sessionId: 's', title: null, customTitle: false }));
    await client.rename('s/1', null);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe('/api/sessions/s%2F1');
    expect(init?.method).toBe('PATCH');
    expect(init?.body).toBe('{"title":null}');
    expect((init?.headers as Record<string, string>)['Content-Type']).toBe('application/json');
  });

  it('treats 204 as success for delete and account delete', async () => {
    const { client, fetchImpl } = api(() => new Response(null, { status: 204 }));
    await expect(client.remove('s')).resolves.toBeUndefined();
    await expect(client.deleteAccount('pw')).resolves.toBeUndefined();
    expect(fetchImpl.mock.calls[1]![1]?.body).toBe('{"password":"pw"}');
  });

  it('keeps the server error code, status and Retry-After', async () => {
    const { client } = api(() => json(429, err('RATE_LIMITED'), { 'retry-after': '30' }));
    const e = await client.deleteAccount('pw').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(MeetingsApiError);
    expect((e as MeetingsApiError).status).toBe(429);
    expect((e as MeetingsApiError).info.code).toBe('RATE_LIMITED');
    expect((e as MeetingsApiError).retryAfterSec).toBe(30);
  });

  it('maps a 409 on delete to INVALID_STATE', async () => {
    const { client } = api(() => json(409, err('INVALID_STATE', 'End the meeting before deleting it.')));
    const e = (await client.remove('s').catch((x: unknown) => x)) as MeetingsApiError;
    expect(e.status).toBe(409);
    expect(e.info.code).toBe('INVALID_STATE');
  });

  it('turns a network failure into a retryable CONNECTION_LOST', async () => {
    const client = new HttpMeetingsApi({ fetchImpl: async () => Promise.reject(new TypeError('fail')) });
    const e = (await client.list({}).catch((x: unknown) => x)) as MeetingsApiError;
    expect(e.status).toBe(0);
    expect(e.info).toMatchObject({ code: 'CONNECTION_LOST', retryable: true });
  });

  it('falls back to a generic error for a non-JSON failure body', async () => {
    const { client } = api(() => new Response('<html>', { status: 502 }));
    const e = (await client.list({}).catch((x: unknown) => x)) as MeetingsApiError;
    expect(e.info).toMatchObject({ code: 'INTERNAL_ERROR', retryable: true });
  });

  it('returns the export blob with the server file name, or a safe default', async () => {
    const { client } = api(() =>
      new Response('{"a":1}', { status: 200, headers: { 'content-disposition': 'attachment; filename="minuvo-export-2026-01-05.json"' } }),
    );
    const out = await client.exportAccount();
    expect(out.filename).toBe('minuvo-export-2026-01-05.json');
    expect(await out.blob.text()).toBe('{"a":1}');
    const { client: c2 } = api(() => new Response('{}', { status: 200, headers: { 'content-disposition': 'attachment; filename="../x/y"' } }));
    expect((await c2.exportAccount()).filename).toMatch(/^minuvo-export-\d{4}-\d{2}-\d{2}\.json$/);
  });
});

describe('splitSnippet', () => {
  const text = (parts: ReturnType<typeof splitSnippet>) => parts.map((p) => (p.mark ? `[${p.text}]` : p.text)).join('');

  it('marks the server ranges and nothing else', () => {
    expect(text(splitSnippet('Ofis İstanbul’da açılıyor', [[5, 16]]))).toBe('Ofis [İstanbul’da] açılıyor');
  });

  it('puts the marks on the right characters for dotted and dotless I', () => {
    // Lowercasing "İstanbul" with tr/en rules changes its length (en: "i̇stanbul" = 9 units), so ranges
    // must be applied to the original string, never to a folded copy.
    expect('İstanbul'.toLowerCase().length).not.toBe('İstanbul'.length);
    const snippet = 'Bugün İstanbul ve ISPARTA ve ısıtma';
    const ranges: Array<[number, number]> = [[6, 14], [18, 25], [29, 35]];
    expect(text(splitSnippet(snippet, ranges))).toBe('Bugün [İstanbul] ve [ISPARTA] ve [ısıtma]');
  });

  it('drops invalid, overlapping and out-of-range ranges instead of throwing', () => {
    expect(text(splitSnippet('abcdef', [[2, 4], [3, 5], [9, 12], [-1, 1.5], [4, 4]]))).toBe('ab[cd]ef');
  });

  it('never cuts a surrogate pair in half', () => {
    const parts = splitSnippet('a😀b', [[2, 3]]);
    expect(parts.map((p) => p.text).join('')).toBe('a😀b');
    expect(parts.find((p) => p.mark)?.text).toBe('😀');
  });

  it('returns the whole text unmarked without ranges', () => {
    expect(splitSnippet('hello', [])).toEqual([{ text: 'hello', mark: false }]);
    expect(splitSnippet('', [])).toEqual([]);
  });
});

describe('demoMeetingsApi', () => {
  it('serves the demo states from the query string', async () => {
    const { demoMeetingsApi } = await import('../src/meetings/mock-meetings');
    expect((await demoMeetingsApi('').list({})).items.length).toBeGreaterThan(3);
    expect((await demoMeetingsApi('?demo-meetings=empty').list({})).items).toEqual([]);
    await expect(demoMeetingsApi('?demo-meetings=error').list({})).rejects.toMatchObject({ status: 0 });
    await expect(demoMeetingsApi('?demo-meetings=unavailable').search({ q: 'x' })).rejects.toMatchObject({ status: 503 });
    expect((await demoMeetingsApi('?demo-meetings=many').list({ limit: 100 })).items).toHaveLength(45);
  });
});

describe('a 401 from the meetings API', () => {
  it('goes through the shared fetch and tells the auth listeners once (logout path)', async () => {
    const { onUnauthorized } = await import('../src/net/http');
    const heard = vi.fn();
    const off = onUnauthorized(heard);
    const real = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ error: { code: 'UNAUTHENTICATED', message: 'x', retryable: false } }), { status: 401 })) as typeof fetch;
    try {
      const e = (await new HttpMeetingsApi().list({}).catch((x: unknown) => x)) as MeetingsApiError;
      expect(e.status).toBe(401);
      expect(heard).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.fetch = real;
      off();
    }
  });
});
