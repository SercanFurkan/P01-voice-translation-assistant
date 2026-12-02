import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SttCloseEvent, SttFinalEvent, SttPartialEvent, SttStreamOptions } from '@p01/shared';
import { AUDIO_FORMAT } from '@p01/shared';
import { SonioxSttProvider } from '../src/stt/soniox/provider';
import { isProviderError } from '../src/errors';
import { FakeSoniox, sleep, waitUntil } from './helpers/fake-soniox';

const KEY = 'test-secret-key-0123456789';
const OPTIONS: SttStreamOptions = {
  languageHints: ['tr', 'en'],
  audio: AUDIO_FORMAT,
  maxEndpointDelayMs: 1000,
  clientReferenceId: 'sess-abc',
};

let fake: FakeSoniox;
const consoleSpies: Array<ReturnType<typeof vi.spyOn>> = [];

beforeEach(async () => {
  fake = await FakeSoniox.start();
  for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    consoleSpies.push(vi.spyOn(console, m).mockImplementation(() => undefined));
  }
});
afterEach(async () => {
  // The key must never reach any console output.
  for (const spy of consoleSpies) {
    expect(JSON.stringify(spy.mock.calls)).not.toContain(KEY);
    spy.mockRestore();
  }
  consoleSpies.length = 0;
  await fake.stop();
});

function makeProvider(overrides: Partial<ConstructorParameters<typeof SonioxSttProvider>[0]> = {}) {
  return new SonioxSttProvider({
    apiKey: KEY,
    wsUrl: fake.url,
    openSettleMs: 30,
    keepaliveIdleMs: 80,
    keepaliveCheckMs: 20,
    endTimeoutMs: 300,
    connectTimeoutMs: 1000,
    ...overrides,
  });
}

function collector() {
  const partials: SttPartialEvent[] = [];
  const finals: SttFinalEvent[] = [];
  const closes: SttCloseEvent[] = [];
  return {
    partials,
    finals,
    closes,
    handlers: {
      onPartial: (e: SttPartialEvent) => partials.push(e),
      onFinal: (e: SttFinalEvent) => finals.push(e),
      onClose: (e: SttCloseEvent) => closes.push(e),
    },
  };
}

const tok = (text: string, start: number, end: number, extra: Record<string, unknown> = {}) => ({
  text, start_ms: start, end_ms: end, confidence: 0.9, is_final: true, language: 'tr', ...extra,
});

describe('SonioxSttProvider: connection and config', () => {
  it('sends the key only as a Bearer header and the exact config as the first text frame', async () => {
    const c = collector();
    const provider = makeProvider();
    const stream = await provider.openStream(OPTIONS, c.handlers);
    expect(fake.headers?.authorization).toBe(`Bearer ${KEY}`);
    expect(fake.received).toHaveLength(1);
    const config = JSON.parse(fake.texts[0] as string);
    expect(config).toEqual({
      model: 'stt-rt-v6',
      audio_format: 'pcm_s16le',
      sample_rate: 16000,
      num_channels: 1,
      language_hints: ['tr', 'en'],
      enable_language_identification: true,
      enable_endpoint_detection: true,
      max_endpoint_delay_ms: 1000,
      client_reference_id: 'sess-abc',
    });
    expect(fake.texts[0]).not.toContain(KEY); // no deprecated api_key field
    stream.abort();
  });

  it('uses configured model and omits client_reference_id when not given', async () => {
    const stream = await makeProvider({ model: 'stt-rt-x' }).openStream(
      { languageHints: ['en'], audio: AUDIO_FORMAT, maxEndpointDelayMs: 700 },
      collector().handlers,
    );
    const config = JSON.parse(fake.texts[0] as string);
    expect(config.model).toBe('stt-rt-x');
    expect(config.max_endpoint_delay_ms).toBe(700);
    expect('client_reference_id' in config).toBe(false);
    stream.abort();
  });

  it('refuses to be built without a key, and never serializes the key', () => {
    expect(() => new SonioxSttProvider({ apiKey: '' })).toThrow();
    const p = makeProvider();
    expect(JSON.stringify(p)).not.toContain(KEY);
    expect(JSON.stringify(Object.keys(p))).not.toContain(KEY);
  });
});

describe('SonioxSttProvider: audio, tokens, control messages', () => {
  it('passes binary audio through unchanged and in order', async () => {
    const stream = await makeProvider().openStream(OPTIONS, collector().handlers);
    const a = new Uint8Array([1, 2, 3, 4]);
    const b = new Uint8Array(3200).fill(9);
    stream.write(a);
    stream.write(b);
    stream.write(new Uint8Array(0)); // ignored
    await waitUntil(() => fake.binaries.length === 2);
    expect([...fake.binaries[0]!]).toEqual([1, 2, 3, 4]);
    expect(fake.binaries[1]!.length).toBe(3200);
    stream.abort();
  });

  it('turns server tokens into partial and final events', async () => {
    const c = collector();
    const stream = await makeProvider().openStream(OPTIONS, c.handlers);
    fake.sendJson({ tokens: [tok('Merhaba', 0, 400, { is_final: false })] });
    await waitUntil(() => c.partials.length === 1);
    fake.sendJson({
      tokens: [tok('Merhaba', 0, 400), tok(' dünya', 400, 900), tok('.', 900, 910), tok(' Hello', 1000, 1300, { is_final: false, language: 'en' })],
      final_audio_proc_ms: 910,
      total_audio_proc_ms: 1300,
    });
    await waitUntil(() => c.finals.length === 1);
    expect(c.finals[0]).toEqual({ text: 'Merhaba dünya.', language: 'tr', startMs: 0, endMs: 910, confidence: 0.9 });
    expect(c.partials.at(-1)).toEqual({ text: 'Hello', language: 'en', startMs: 1000 });
    stream.abort();
  });

  it('finalize() sends {"type":"finalize"} and <fin> yields the final', async () => {
    const c = collector();
    const stream = await makeProvider().openStream(OPTIONS, c.handlers);
    stream.finalize();
    await waitUntil(() => fake.texts.length === 2);
    expect(JSON.parse(fake.texts[1] as string)).toEqual({ type: 'finalize' });
    fake.sendJson({ tokens: [tok('Tamam', 0, 300), { text: '<fin>', is_final: true }] });
    await waitUntil(() => c.finals.length === 1);
    expect(c.finals[0]?.text).toBe('Tamam');
    stream.abort();
  });

  it('ignores malformed / non-JSON text frames', async () => {
    const c = collector();
    const stream = await makeProvider().openStream(OPTIONS, c.handlers);
    fake.sendRaw('not json');
    fake.sendRaw('[1,2]');
    fake.sendJson({ tokens: [tok('Ok', 0, 100, { is_final: false })] });
    await waitUntil(() => c.partials.length === 1);
    expect(c.closes).toHaveLength(0);
    stream.abort();
  });
});

describe('SonioxSttProvider: keepalive', () => {
  it('sends {"type":"keepalive"} after idle time and not while audio flows', async () => {
    const stream = await makeProvider().openStream(OPTIONS, collector().handlers);
    // keep sending audio for ~200 ms -> no keepalive
    for (let i = 0; i < 10; i++) {
      stream.write(new Uint8Array(320));
      await sleep(20);
    }
    expect(fake.texts.filter((t) => t.includes('keepalive'))).toHaveLength(0);
    // go silent
    await waitUntil(() => fake.texts.some((t) => t.includes('keepalive')), 1000);
    expect(JSON.parse(fake.texts.find((t) => t.includes('keepalive')) as string)).toEqual({ type: 'keepalive' });
    // and it repeats while silence continues
    await waitUntil(() => fake.texts.filter((t) => t.includes('keepalive')).length >= 2, 1000);
    stream.abort();
  });

  it('stops sending keepalives after abort()', async () => {
    const stream = await makeProvider().openStream(OPTIONS, collector().handlers);
    stream.abort();
    const before = fake.received.length;
    await sleep(200);
    expect(fake.received.length).toBe(before);
  });
});

describe('SonioxSttProvider: graceful end', () => {
  it('sends an empty TEXT frame, delivers remaining tokens, resolves after exactly one onClose("completed")', async () => {
    const c = collector();
    fake.onFrame = (frame) => {
      if (frame.kind === 'text' && frame.text === '') {
        fake.sendJson({ tokens: [tok('Son', 0, 300), tok(' söz', 300, 700), { text: '<end>', is_final: true }] });
        fake.sendJson({ tokens: [], finished: true });
      }
    };
    const stream = await makeProvider().openStream(OPTIONS, c.handlers);
    stream.write(new Uint8Array(320));
    await stream.end();
    const empty = fake.received.find((r) => r.kind === 'text' && r.text === '');
    expect(empty).toBeDefined();
    expect(empty?.kind).toBe('text');
    expect(c.finals.map((f) => f.text)).toEqual(['Son söz']);
    expect(c.closes).toEqual([{ reason: 'completed' }]);
    await sleep(50);
    expect(c.closes).toHaveLength(1);
  });

  it('writes after end() are dropped; end() is idempotent', async () => {
    const c = collector();
    fake.onFrame = (frame) => {
      if (frame.kind === 'text' && frame.text === '') fake.sendJson({ tokens: [], finished: true });
    };
    const stream = await makeProvider().openStream(OPTIONS, c.handlers);
    const p1 = stream.end();
    stream.write(new Uint8Array(320));
    const p2 = stream.end();
    await Promise.all([p1, p2]);
    expect(fake.binaries).toHaveLength(0);
    await stream.end();
    expect(c.closes).toHaveLength(1);
  });

  it('times out waiting for finished: flushes the open tail and completes', async () => {
    const c = collector();
    const stream = await makeProvider({ endTimeoutMs: 100 }).openStream(OPTIONS, c.handlers);
    fake.sendJson({ tokens: [tok('Yarım', 0, 300), tok(' kalan', 300, 600, { is_final: false })] });
    await waitUntil(() => c.partials.length === 1);
    await stream.end();
    expect(c.finals.map((f) => f.text)).toEqual(['Yarım kalan']);
    expect(c.closes).toEqual([{ reason: 'completed' }]);
  });

  it('server closing the socket during end() completes with the flushed tail', async () => {
    const c = collector();
    fake.onFrame = (frame, ws) => {
      if (frame.kind === 'text' && frame.text === '') {
        fake.sendJson({ tokens: [tok('Bitti', 0, 300)] });
        ws.close(1000);
      }
    };
    const stream = await makeProvider().openStream(OPTIONS, c.handlers);
    await stream.end();
    expect(c.finals.map((f) => f.text)).toEqual(['Bitti']);
    expect(c.closes).toEqual([{ reason: 'completed' }]);
  });

  it('`finished` without end() is reported as a retryable drop', async () => {
    const c = collector();
    const stream = await makeProvider().openStream(OPTIONS, c.handlers);
    fake.sendJson({ tokens: [], finished: true });
    await waitUntil(() => c.closes.length === 1);
    expect(c.closes[0]).toMatchObject({ reason: 'error', error: { code: 'STT_STREAM_DROPPED', retryable: true } });
    stream.abort();
    expect(c.closes).toHaveLength(1);
  });
});

describe('SonioxSttProvider: abort', () => {
  it('calls onClose("completed") once, synchronously, and drops later writes', async () => {
    const c = collector();
    const stream = await makeProvider().openStream(OPTIONS, c.handlers);
    stream.abort();
    expect(c.closes).toEqual([{ reason: 'completed' }]);
    stream.abort();
    stream.write(new Uint8Array(320));
    stream.finalize();
    await sleep(50);
    expect(c.closes).toHaveLength(1);
    expect(fake.binaries).toHaveLength(0);
    await stream.end(); // resolves immediately when already closed
  });

  it('no events are delivered after close', async () => {
    const c = collector();
    const stream = await makeProvider().openStream(OPTIONS, c.handlers);
    stream.abort();
    fake.sendJson({ tokens: [tok('Geç', 0, 100)] });
    await sleep(50);
    expect(c.partials).toHaveLength(0);
    expect(c.finals).toHaveLength(0);
  });
});

describe('SonioxSttProvider: error mapping (mid-session error JSON)', () => {
  const cases: Array<[number, string, string, boolean]> = [
    [401, 'unauthenticated', 'STT_AUTH_FAILED', false],
    [403, 'permission_denied', 'STT_AUTH_FAILED', false],
    [402, 'organization_balance_exhausted', 'STT_QUOTA_EXCEEDED', false],
    [429, 'limit_exceeded', 'STT_RATE_LIMITED', true],
    [400, 'invalid_request', 'STT_BAD_REQUEST', false],
    [408, 'request_timeout', 'STT_STREAM_DROPPED', true],
    [413, 'max_duration_reached', 'STT_STREAM_DROPPED', true],
    [500, 'internal_error', 'STT_STREAM_DROPPED', true],
    [503, 'service_unavailable', 'STT_STREAM_DROPPED', true],
  ];
  for (const [status, type, code, retryable] of cases) {
    it(`${status} ${type} -> ${code} (retryable=${retryable})`, async () => {
      const c = collector();
      const stream = await makeProvider().openStream(OPTIONS, c.handlers);
      fake.sendJson({ tokens: [], error_code: status, error_type: type, error_message: 'details here' });
      await waitUntil(() => c.closes.length === 1);
      expect(c.closes[0]).toMatchObject({ reason: 'error', error: { code, retryable } });
      expect(c.closes[0]?.error?.message).toContain('details here');
      // a socket close after the error JSON must not produce a second onClose
      await sleep(50);
      expect(c.closes).toHaveLength(1);
      stream.abort();
      expect(c.closes).toHaveLength(1);
    });
  }

  it('429 carries a retryAfterMs hint', async () => {
    const c = collector();
    await makeProvider().openStream(OPTIONS, c.handlers);
    fake.sendJson({ error_code: 429, error_type: 'limit_exceeded', error_message: 'x' });
    await waitUntil(() => c.closes.length === 1);
    expect(c.closes[0]?.error?.retryAfterMs).toBeGreaterThan(0);
  });

  it('redacts the key if upstream text echoes it', async () => {
    const c = collector();
    await makeProvider().openStream(OPTIONS, c.handlers);
    fake.sendJson({ error_code: 401, error_type: 'unauthenticated', error_message: `bad key ${KEY} / Bearer ${KEY}` });
    await waitUntil(() => c.closes.length === 1);
    expect(JSON.stringify(c.closes[0])).not.toContain(KEY);
    expect(c.closes[0]?.error?.message).toContain('[redacted]');
  });

  it('unexpected socket close mid-session -> retryable STT_STREAM_DROPPED, onClose once', async () => {
    const c = collector();
    await makeProvider().openStream(OPTIONS, c.handlers);
    fake.socket?.close(1011, 'boom');
    await waitUntil(() => c.closes.length === 1);
    expect(c.closes[0]).toMatchObject({ reason: 'error', error: { code: 'STT_STREAM_DROPPED', retryable: true } });
    await sleep(50);
    expect(c.closes).toHaveLength(1);
  });

  it('abrupt socket termination -> retryable STT_STREAM_DROPPED, onClose once', async () => {
    const c = collector();
    await makeProvider().openStream(OPTIONS, c.handlers);
    fake.socket?.terminate();
    await waitUntil(() => c.closes.length === 1);
    expect(c.closes[0]?.error?.code).toBe('STT_STREAM_DROPPED');
    await sleep(50);
    expect(c.closes).toHaveLength(1);
  });

  it('a throwing handler does not break the stream', async () => {
    const c = collector();
    const stream = await makeProvider().openStream(OPTIONS, {
      ...c.handlers,
      onPartial: () => {
        throw new Error('handler bug');
      },
    });
    fake.sendJson({ tokens: [tok('A', 0, 100, { is_final: false })] });
    fake.sendJson({ tokens: [tok('B', 0, 100), { text: '<end>', is_final: true }] });
    await waitUntil(() => c.finals.length === 1);
    stream.abort();
  });
});

describe('SonioxSttProvider: openStream failures', () => {
  const handshake: Array<[number, string, boolean]> = [
    [401, 'STT_AUTH_FAILED', false],
    [403, 'STT_AUTH_FAILED', false],
    [402, 'STT_QUOTA_EXCEEDED', false],
    [429, 'STT_RATE_LIMITED', true],
    [503, 'STT_UNAVAILABLE', true],
  ];
  for (const [status, code, retryable] of handshake) {
    it(`HTTP ${status} on upgrade rejects with ${code}`, async () => {
      fake.rejectStatus = status;
      const c = collector();
      const err = await makeProvider().openStream(OPTIONS, c.handlers).catch((e) => e);
      expect(isProviderError(err)).toBe(true);
      expect(err).toMatchObject({ code, retryable });
      expect(JSON.stringify(err.message)).not.toContain(KEY);
      expect(c.closes).toHaveLength(0);
    });
  }

  it('error JSON right after the start message rejects openStream (bad key) and never calls onClose', async () => {
    fake.onFrame = () => fake.sendJson({ tokens: [], error_code: 401, error_type: 'unauthenticated', error_message: 'Invalid API key' });
    const c = collector();
    const err = await makeProvider({ openSettleMs: 300 }).openStream(OPTIONS, c.handlers).catch((e) => e);
    expect(isProviderError(err)).toBe(true);
    expect(err).toMatchObject({ code: 'STT_AUTH_FAILED', retryable: false });
    await sleep(50);
    expect(c.closes).toHaveLength(0);
  });

  it('connection refused -> retryable STT_UNAVAILABLE', async () => {
    const dead = makeProvider({ wsUrl: 'ws://127.0.0.1:1' }); // nothing listens on port 1
    const err = await dead.openStream(OPTIONS, collector().handlers).catch((e) => e);
    expect(isProviderError(err)).toBe(true);
    expect(err).toMatchObject({ code: 'STT_UNAVAILABLE', retryable: true });
    expect(err.message).not.toContain(KEY);
  });

  it('handshake timeout -> STT_UNAVAILABLE', async () => {
    // A server that accepts TCP but never completes the upgrade.
    const net = await import('node:net');
    const sockets: import('node:net').Socket[] = [];
    const server = net.createServer((socket) => {
      sockets.push(socket);
      socket.on('error', () => undefined);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as { port: number }).port;
    try {
      const provider = makeProvider({ wsUrl: `ws://127.0.0.1:${port}`, connectTimeoutMs: 100 });
      const err = await provider.openStream(OPTIONS, collector().handlers).catch((e) => e);
      expect(err).toMatchObject({ code: 'STT_UNAVAILABLE', retryable: true });
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

describe('SonioxSttProvider: diarization', () => {
  const BASE_CONFIG = {
    model: 'stt-rt-v6',
    audio_format: 'pcm_s16le',
    sample_rate: 16000,
    num_channels: 1,
    language_hints: ['tr', 'en'],
    enable_language_identification: true,
    enable_endpoint_detection: true,
    max_endpoint_delay_ms: 1000,
    client_reference_id: 'sess-abc',
  };

  it('sends enable_speaker_diarization only when diarization is true', async () => {
    const on = await makeProvider().openStream({ ...OPTIONS, diarization: true }, collector().handlers);
    expect(JSON.parse(fake.texts[0] as string)).toEqual({ ...BASE_CONFIG, enable_speaker_diarization: true });
    on.abort();
  });

  it('start JSON is byte-identical to today when diarization is off or absent', async () => {
    const absent = await makeProvider().openStream(OPTIONS, collector().handlers);
    const first = fake.texts[0] as string;
    absent.abort();
    expect(first).toBe(JSON.stringify(BASE_CONFIG));
    const off = await makeProvider().openStream({ ...OPTIONS, diarization: false }, collector().handlers);
    expect(fake.texts[1]).toBe(first);
    expect(first).not.toContain('diarization');
    off.abort();
  });

  it('delivers speaker labels on partial and final events, and none when the server sends none', async () => {
    const c = collector();
    const stream = await makeProvider().openStream({ ...OPTIONS, diarization: true }, c.handlers);
    fake.sendJson({ tokens: [tok('Hello', 0, 400, { is_final: false, speaker: '2', language: 'en' })] });
    await waitUntil(() => c.partials.length === 1);
    expect(c.partials[0]).toEqual({ text: 'Hello', language: 'en', startMs: 0, speaker: '2' });
    fake.sendJson({ tokens: [tok('Hello', 0, 400, { speaker: '1', language: 'en' }), tok('.', 400, 410, { language: 'en' })] });
    await waitUntil(() => c.finals.length === 1);
    expect(c.finals[0]).toEqual({ text: 'Hello.', language: 'en', startMs: 0, endMs: 410, confidence: 0.9, speaker: '1' });
    fake.sendJson({ tokens: [tok('Plain', 500, 900), tok('.', 900, 910), { text: '<end>', is_final: true }] });
    await waitUntil(() => c.finals.length === 2);
    expect(c.finals[1]).not.toHaveProperty('speaker');
    stream.abort();
  });

  it('onRawResponse sees every parsed server message, and a throwing tap does not break the stream', async () => {
    const raw: unknown[] = [];
    const provider = makeProvider({
      onRawResponse: (r) => {
        raw.push(r);
        throw new Error('tap failure');
      },
    });
    const c = collector();
    const stream = await provider.openStream({ ...OPTIONS, diarization: true }, c.handlers);
    fake.sendJson({ tokens: [tok('Hi', 0, 300, { speaker: '1' }), tok('.', 300, 310)], total_audio_proc_ms: 310 });
    await waitUntil(() => c.finals.length === 1);
    expect(raw).toHaveLength(1);
    expect(raw[0]).toMatchObject({ total_audio_proc_ms: 310 });
    stream.abort();
  });
});
