import { describe, expect, it } from 'vitest';
import type { PostDiarizationRequest } from '@p01/shared';
import { SonioxAsyncDiarizer, parseTokens, wavHeader } from '../src/stt/soniox/async-diarizer';
import { createSpeechServices } from '../src/index';

const KEY = 'sk-test-secret-key';

interface Call {
  method: string;
  url: string;
  auth: string | null;
  body: unknown;
}

/** Fake Soniox REST API: records every call, answers by route. `statuses` is the poll sequence. */
function fakeSoniox(opts: {
  statuses?: string[];
  tokens?: unknown[];
  failOn?: { method: string; path: RegExp; status: number; body?: unknown; times?: number };
  errorStatus?: { error_type: string; error_message: string };
} = {}) {
  const calls: Call[] = [];
  const statuses = [...(opts.statuses ?? ['processing', 'completed'])];
  const json = (status: number, body: unknown) => new Response(status === 204 ? null : JSON.stringify(body), { status });
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const headers = new Headers(init?.headers);
    let body: unknown = null;
    if (typeof init?.body === 'string') body = JSON.parse(init.body);
    else if (init?.body instanceof FormData) {
      const file = init.body.get('file') as File;
      body = { filename: file.name, size: file.size, head: Buffer.from(await file.slice(0, 4).arrayBuffer()).toString('ascii'), ref: init.body.get('client_reference_id') };
    }
    calls.push({ method, url, auth: headers.get('authorization'), body });
    const path = new URL(url).pathname;
    if (opts.failOn && opts.failOn.method === method && opts.failOn.path.test(path) && (opts.failOn.times === undefined || opts.failOn.times-- > 0)) return json(opts.failOn.status, opts.failOn.body ?? { message: `bad ${KEY}` });
    if (method === 'POST' && path === '/v1/files') return json(201, { id: 'file-1', filename: 'meeting.wav', size: 1 });
    if (method === 'POST' && path === '/v1/transcriptions') return json(201, { id: 'tr-1', status: 'queued' });
    if (method === 'GET' && path === '/v1/transcriptions/tr-1') {
      const status = statuses.shift() ?? 'completed';
      return json(200, { id: 'tr-1', status, audio_duration_ms: 4000, ...(status === 'error' ? opts.errorStatus : {}) });
    }
    if (method === 'GET' && path === '/v1/transcriptions/tr-1/transcript') return json(200, { id: 'tr-1', text: 'x', tokens: opts.tokens ?? [] });
    if (method === 'DELETE') return json(204, null);
    return json(404, { message: 'nope' });
  }) as typeof fetch;
  return { calls, fetchImpl };
}

function diarizer(fake: ReturnType<typeof fakeSoniox>, extra: Partial<ConstructorParameters<typeof SonioxAsyncDiarizer>[0]> = {}) {
  return new SonioxAsyncDiarizer({
    apiKey: KEY,
    apiUrl: 'https://api.example.test/',
    fetch: fake.fetchImpl,
    openFile: async () => new Blob([new Uint8Array(3200)]),
    sleep: async () => {},
    ...extra,
  });
}

const REQ: PostDiarizationRequest = { audioPath: '/tmp/x.pcm', audioMs: 100, languageHints: ['tr', 'en'], clientReferenceId: 'sess-1' };

describe('wavHeader', () => {
  it('describes 16 kHz mono s16le with the data size', () => {
    const h = wavHeader(3200);
    expect(h.length).toBe(44);
    expect(h.toString('ascii', 0, 4)).toBe('RIFF');
    expect(h.readUInt32LE(4)).toBe(36 + 3200);
    expect(h.toString('ascii', 8, 16)).toBe('WAVEfmt ');
    expect(h.readUInt16LE(20)).toBe(1);
    expect(h.readUInt16LE(22)).toBe(1);
    expect(h.readUInt32LE(24)).toBe(16000);
    expect(h.readUInt32LE(28)).toBe(32000);
    expect(h.readUInt16LE(34)).toBe(16);
    expect(h.readUInt32LE(40)).toBe(3200);
  });
});

describe('parseTokens', () => {
  it('keeps labelled tokens only, drops text and bad entries, sorts by start', () => {
    const tokens = parseTokens({
      tokens: [
        { text: ' b', start_ms: 500, end_ms: 700, speaker: '2' },
        { text: ' a', start_ms: 0, end_ms: 400, speaker: '1' },
        { text: '.', start_ms: 700, end_ms: 710 },
        { text: ' x', start_ms: 800, end_ms: 700, speaker: '1' },
        { text: ' y', start_ms: 900, end_ms: 950, speaker: '1', translation_status: 'translation' },
        { text: ' z', start_ms: 1000, end_ms: 1100, speaker: 3 },
        'junk',
      ],
    });
    expect(tokens).toEqual([
      { startMs: 0, endMs: 400, speaker: '1' },
      { startMs: 500, endMs: 700, speaker: '2' },
      { startMs: 1000, endMs: 1100, speaker: '3' },
    ]);
    expect(parseTokens(null)).toEqual([]);
  });
});

describe('SonioxAsyncDiarizer', () => {
  it('uploads WAV, creates a diarized transcription, polls, reads tokens and deletes both', async () => {
    const fake = fakeSoniox({ tokens: [{ text: ' hi', start_ms: 10, end_ms: 200, speaker: '1' }] });
    const result = await diarizer(fake).diarize(REQ);
    expect(result).toEqual({ tokens: [{ startMs: 10, endMs: 200, speaker: '1' }], audioMs: 4000 });
    expect(fake.calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      'POST /v1/files',
      'POST /v1/transcriptions',
      'GET /v1/transcriptions/tr-1',
      'GET /v1/transcriptions/tr-1',
      'GET /v1/transcriptions/tr-1/transcript',
      'DELETE /v1/transcriptions/tr-1',
      'DELETE /v1/files/file-1',
    ]);
    expect(fake.calls.every((c) => c.auth === `Bearer ${KEY}`)).toBe(true);
    expect(fake.calls[0]!.url.startsWith('https://api.example.test/v1/')).toBe(true);
    expect(fake.calls[0]!.body).toEqual({ filename: 'meeting.wav', size: 44 + 3200, head: 'RIFF', ref: 'sess-1' });
    expect(fake.calls[1]!.body).toEqual({
      model: 'stt-async-v6',
      file_id: 'file-1',
      enable_speaker_diarization: true,
      language_hints: ['tr', 'en'],
      client_reference_id: 'sess-1',
    });
  });

  it('maps HTTP errors, never leaks the key, and still deletes the file', async () => {
    const fake = fakeSoniox({ failOn: { method: 'POST', path: /^\/v1\/transcriptions$/, status: 401 } });
    const err = await diarizer(fake).diarize(REQ).then(() => { throw new Error('expected a rejection'); }, (e: unknown) => e as Error & { code: string; retryable: boolean });
    expect(err.code).toBe('STT_AUTH_FAILED');
    expect(err.retryable).toBe(false);
    expect(err.message).not.toContain(KEY);
    expect(fake.calls.at(-1)).toMatchObject({ method: 'DELETE', url: 'https://api.example.test/v1/files/file-1' });
  });

  it('a 5xx is STT_UNAVAILABLE (retryable); 402 is STT_QUOTA_EXCEEDED', async () => {
    const five = await diarizer(fakeSoniox({ failOn: { method: 'POST', path: /^\/v1\/files$/, status: 503 } })).diarize(REQ).then(() => { throw new Error('expected a rejection'); }, (e: unknown) => e as { code: string; retryable: boolean });
    expect(five).toMatchObject({ code: 'STT_UNAVAILABLE', retryable: true });
    const quota = await diarizer(fakeSoniox({ failOn: { method: 'POST', path: /^\/v1\/files$/, status: 402 } })).diarize(REQ).then(() => { throw new Error('expected a rejection'); }, (e: unknown) => e as { code: string });
    expect(quota.code).toBe('STT_QUOTA_EXCEEDED');
  });

  it('onUploaded runs right after the upload, before the transcription is created', async () => {
    const fake = fakeSoniox();
    let callsAtUpload = -1;
    await diarizer(fake).diarize(REQ, { onUploaded: () => void (callsAtUpload = fake.calls.length) });
    expect(callsAtUpload).toBe(1);
    expect(fake.calls[0]).toMatchObject({ method: 'POST', url: 'https://api.example.test/v1/files' });
    // Not called when the upload fails.
    let uploaded = false;
    await diarizer(fakeSoniox({ failOn: { method: 'POST', path: /^\/v1\/files$/, status: 503 } }))
      .diarize(REQ, { onUploaded: () => void (uploaded = true) })
      .catch(() => undefined);
    expect(uploaded).toBe(false);
  });

  it('polling retries a 429 / 5xx up to twice, then gives up', async () => {
    const twice = fakeSoniox({ failOn: { method: 'GET', path: /^\/v1\/transcriptions\/tr-1$/, status: 503, times: 2 } });
    await expect(diarizer(twice).diarize(REQ)).resolves.toMatchObject({ audioMs: 4000 });
    const thrice = fakeSoniox({ failOn: { method: 'GET', path: /^\/v1\/transcriptions\/tr-1$/, status: 429, times: 3 } });
    await expect(diarizer(thrice).diarize(REQ)).rejects.toMatchObject({ code: 'STT_RATE_LIMITED' });
    expect(thrice.calls.filter((c) => c.method === 'DELETE')).toHaveLength(2);
    const bad = fakeSoniox({ failOn: { method: 'GET', path: /^\/v1\/transcriptions\/tr-1$/, status: 400, times: 1 } });
    await expect(diarizer(bad).diarize(REQ)).rejects.toMatchObject({ retryable: false });
  });

  it('rejects a non-https SONIOX_API_URL', () => {
    expect(() => diarizer(fakeSoniox(), { apiUrl: 'http://api.soniox.com' })).toThrow(/https/);
  });

  it('a transcription with status "error" rejects and cleans up both', async () => {
    const fake = fakeSoniox({ statuses: ['error'], errorStatus: { error_type: 'audio_decode_error', error_message: 'bad audio' } });
    const err = await diarizer(fake).diarize(REQ).then(() => { throw new Error('expected a rejection'); }, (e: unknown) => e as Error & { code: string });
    expect(err.code).toBe('STT_BAD_REQUEST');
    expect(err.message).toContain('audio_decode_error');
    const deletes = fake.calls.filter((c) => c.method === 'DELETE').map((c) => new URL(c.url).pathname);
    expect(deletes).toEqual(['/v1/transcriptions/tr-1', '/v1/files/file-1']);
  });

  it('an abort while polling rejects and still deletes transcription and file', async () => {
    const fake = fakeSoniox({ statuses: Array(100).fill('processing') });
    const ctrl = new AbortController();
    let polls = 0;
    const d = diarizer(fake, {
      sleep: async (_ms, signal) => {
        if (++polls === 3) ctrl.abort(new Error('timeout'));
        if (signal?.aborted) throw signal.reason;
      },
    });
    await expect(d.diarize(REQ, { signal: ctrl.signal })).rejects.toThrow('timeout');
    const deletes = fake.calls.filter((c) => c.method === 'DELETE').map((c) => new URL(c.url).pathname);
    expect(deletes).toEqual(['/v1/transcriptions/tr-1', '/v1/files/file-1']);
  });

  it('a failed delete is swallowed (the result still arrives)', async () => {
    const fake = fakeSoniox({ failOn: { method: 'DELETE', path: /^\/v1\/files\//, status: 500 }, tokens: [] });
    await expect(diarizer(fake).diarize(REQ)).resolves.toEqual({ tokens: [], audioMs: 4000 });
  });

  it('network failure is STT_UNAVAILABLE', async () => {
    const d = new SonioxAsyncDiarizer({
      apiKey: KEY,
      fetch: (async () => {
        throw new TypeError('fetch failed');
      }) as typeof fetch,
      openFile: async () => new Blob([new Uint8Array(32)]),
    });
    await expect(d.diarize(REQ)).rejects.toMatchObject({ code: 'STT_UNAVAILABLE', retryable: true });
  });
});

describe('createSpeechServices: postDiarizer', () => {
  it('exists only with a real Soniox key and MOCK_MODE off', () => {
    expect(createSpeechServices({}).postDiarizer).toBeUndefined();
    expect(createSpeechServices({ SONIOX_API_KEY: 'k', MOCK_MODE: 'true' }).postDiarizer).toBeUndefined();
    const real = createSpeechServices({ SONIOX_API_KEY: 'k', SONIOX_ASYNC_MODEL: 'stt-async-x' }).postDiarizer;
    expect(real).toBeInstanceOf(SonioxAsyncDiarizer);
    expect(real?.model).toBe('stt-async-x');
    expect(real?.provider).toBe('soniox');
  });
});
