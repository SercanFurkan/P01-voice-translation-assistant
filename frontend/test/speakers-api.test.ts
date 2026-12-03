import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/net/api';
import { SpeakersApi } from '../src/speakers/speakers-api';
import { speaker } from './fixtures';

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('SpeakersApi', () => {
  it('PATCHes a rename with a JSON body and content type', async () => {
    const fetchImpl = vi.fn(async () => json(200, { speakers: [speaker(2, { displayName: 'Ayşe' })], notesStale: true }));
    const api = new SpeakersApi({ fetchImpl });
    const result = await api.rename('s 1', 'spk-2', 'Ayşe');
    expect(result.notesStale).toBe(true);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/sessions/s%201/speakers/spk-2');
    expect(init.method).toBe('PATCH');
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json');
    expect(JSON.parse(init.body as string)).toEqual({ displayName: 'Ayşe' });
  });

  it('sends null to reset the name', async () => {
    const fetchImpl = vi.fn(async () => json(200, { speakers: [], notesStale: false }));
    await new SpeakersApi({ fetchImpl }).rename('s1', 'spk-1', null);
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({ displayName: null });
  });

  it('POSTs a merge', async () => {
    const fetchImpl = vi.fn(async () => json(200, { speakers: [], notesStale: false }));
    await new SpeakersApi({ fetchImpl }).merge('s1', ['spk-1', 'spk-3'], 'spk-2');
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/sessions/s1/speakers/merge');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ from: ['spk-1', 'spk-3'], into: 'spk-2' });
  });

  it('lists speakers without a body or content type', async () => {
    const fetchImpl = vi.fn(async () => json(200, { speakers: [speaker(1)] }));
    expect(await new SpeakersApi({ fetchImpl }).list('s1')).toEqual([speaker(1)]);
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.method).toBe('GET');
    expect(init.body).toBeUndefined();
    expect((init.headers as Record<string, string>)['Content-Type']).toBeUndefined();
  });

  it('turns an error body into an ApiError with the status', async () => {
    const error = { code: 'INVALID_STATE', message: 'speaker is merged', retryable: false };
    const api = new SpeakersApi({ fetchImpl: async () => json(409, { error }) });
    await expect(api.rename('s1', 'spk-1', 'x')).rejects.toMatchObject({ status: 409, info: error });
  });

  it('maps a network failure to CONNECTION_LOST with status 0', async () => {
    const api = new SpeakersApi({
      fetchImpl: async () => {
        throw new TypeError('failed');
      },
    });
    const failure = await api.merge('s1', ['spk-1'], 'spk-2').catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(ApiError);
    expect(failure).toMatchObject({ status: 0, info: { code: 'CONNECTION_LOST' } });
  });
});
