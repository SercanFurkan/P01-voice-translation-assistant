import { describe, expect, it, vi } from 'vitest';
import { ApiClient, ApiError, type FetchLike } from '../src/net/api';
import { bothInfo, configResponse, notes, readyInfo } from './fixtures';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('ApiClient', () => {
  it('fetches config from /api/config', async () => {
    const fetchImpl = vi.fn<FetchLike>(async () => jsonResponse(configResponse));
    const api = new ApiClient({ fetchImpl });
    await expect(api.getConfig()).resolves.toEqual(configResponse);
    expect(fetchImpl.mock.calls[0]?.[0]).toBe('/api/config');
    expect(fetchImpl.mock.calls[0]?.[1]?.method).toBe('GET');
  });

  it('encodes the session id and POSTs to regenerate the notes', async () => {
    const fetchImpl = vi.fn<FetchLike>(async () => jsonResponse({ notes: readyInfo }, 202));
    const api = new ApiClient({ fetchImpl, baseUrl: 'http://x' });
    await expect(api.requestNotes('a/b')).resolves.toEqual({ notes: readyInfo });
    expect(fetchImpl.mock.calls[0]?.[0]).toBe('http://x/api/sessions/a%2Fb/notes');
    expect(fetchImpl.mock.calls[0]?.[1]?.method).toBe('POST');
  });

  it('POSTs to add or retry one notes language', async () => {
    const fetchImpl = vi.fn<FetchLike>(async () => jsonResponse({ notes: bothInfo }, 202));
    const api = new ApiClient({ fetchImpl });
    await expect(api.requestNotesLanguage('s1', 'en')).resolves.toEqual({ notes: bothInfo });
    expect(fetchImpl.mock.calls[0]?.[0]).toBe('/api/sessions/s1/notes/en');
    expect(fetchImpl.mock.calls[0]?.[1]?.method).toBe('POST');
  });

  it('reads the notes state with ready variants and the live draft', async () => {
    const body = { notes: readyInfo, finalNotes: [notes], liveNotes: null };
    const api = new ApiClient({ fetchImpl: async () => jsonResponse(body) });
    await expect(api.getNotes('s1')).resolves.toEqual(body);
  });

  it('reads the transcript rows and encodes the id', async () => {
    const fetchImpl = vi.fn<FetchLike>(async () => jsonResponse({ segments: [] }));
    const api = new ApiClient({ fetchImpl });
    await expect(api.getSegments('a/b')).resolves.toEqual({ segments: [] });
    expect(fetchImpl.mock.calls[0]?.[0]).toBe('/api/sessions/a%2Fb/segments');
  });

  it('surfaces a stale /summary route as a 404 ApiError', async () => {
    const api = new ApiClient({
      fetchImpl: async () => jsonResponse({ error: { code: 'NOT_FOUND', message: 'x', retryable: false } }, 404),
    });
    await expect(api.getNotes('s1')).rejects.toMatchObject({ status: 404 });
  });

  it('turns ApiErrorResponse into ApiError', async () => {
    const api = new ApiClient({
      fetchImpl: async () =>
        jsonResponse({ error: { code: 'NOT_FOUND', message: 'no such session', retryable: false } }, 404),
    });
    const err = await api.getSession('x').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).info.code).toBe('NOT_FOUND');
    expect((err as ApiError).status).toBe(404);
  });

  it('maps non-JSON error bodies and network failures', async () => {
    const html = new ApiClient({ fetchImpl: async () => new Response('<html>', { status: 502 }) });
    const e1 = (await html.getHealth().catch((e: unknown) => e)) as ApiError;
    expect(e1.info.code).toBe('INTERNAL_ERROR');
    expect(e1.info.retryable).toBe(true);

    const down = new ApiClient({
      fetchImpl: async () => {
        throw new TypeError('Failed to fetch');
      },
    });
    const e2 = (await down.getHealth().catch((e: unknown) => e)) as ApiError;
    expect(e2.info.code).toBe('CONNECTION_LOST');
    expect(e2.status).toBe(0);
  });

  it('times out hanging requests', async () => {
    vi.useFakeTimers();
    try {
      const api = new ApiClient({
        timeoutMs: 1000,
        fetchImpl: (_url, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
          }),
      });
      const p = api.getConfig().catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(1000);
      const err = (await p) as ApiError;
      expect(err.info.code).toBe('CONNECTION_LOST');
      expect(err.message).toMatch(/in time/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('builds download URLs', () => {
    const api = new ApiClient();
    expect(api.transcriptUrl('s1', 'md')).toBe('/api/sessions/s1/transcript?format=md');
    expect(api.notesUrl('s1')).toBe('/api/sessions/s1/notes?format=md');
    expect(api.notesUrl('s1', 'en')).toBe('/api/sessions/s1/notes?format=md&lang=en');
  });
});
