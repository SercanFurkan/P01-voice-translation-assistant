import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AUDIO_FORMAT, type SttFinalEvent, type SttStreamOptions } from '@p01/shared';
import { DEFAULT_TURN_GAP_MS } from '../src/stt/soniox/assembler';
import { parseSpeechEnv } from '../src/env';
import { buildStartMessage } from '../src/stt/soniox/messages';
import { SonioxSttProvider } from '../src/stt/soniox/provider';
import { FakeSoniox, waitUntil } from './helpers/fake-soniox';

const base = { model: 'stt-rt-v6', languageHints: ['en'], maxEndpointDelayMs: 1000, clientReferenceId: 'sess', diarization: true };

/** Soniox `endpoint_sensitivity` / `endpoint_latency_adjustment_level` (WebSocket API reference, DECISIONS §7.6). */
describe('endpoint tuning env (STT_ENDPOINT_SENSITIVITY, STT_ENDPOINT_LATENCY_LEVEL)', () => {
  it('is unset by default', () => {
    const env = parseSpeechEnv({});
    expect(env.endpointSensitivity).toBeUndefined();
    expect(env.endpointLatencyLevel).toBeUndefined();
  });

  it('accepts documented ranges and ignores anything else', () => {
    expect(parseSpeechEnv({ STT_ENDPOINT_SENSITIVITY: '-0.5' }).endpointSensitivity).toBe(-0.5);
    expect(parseSpeechEnv({ STT_ENDPOINT_SENSITIVITY: '1' }).endpointSensitivity).toBe(1);
    for (const bad of ['-1.5', '2', 'abc', '']) expect(parseSpeechEnv({ STT_ENDPOINT_SENSITIVITY: bad }).endpointSensitivity).toBeUndefined();
    expect(parseSpeechEnv({ STT_ENDPOINT_LATENCY_LEVEL: '0' }).endpointLatencyLevel).toBe(0);
    expect(parseSpeechEnv({ STT_ENDPOINT_LATENCY_LEVEL: '3' }).endpointLatencyLevel).toBe(3);
    for (const bad of ['4', '-1', '1.5', 'x']) expect(parseSpeechEnv({ STT_ENDPOINT_LATENCY_LEVEL: bad }).endpointLatencyLevel).toBeUndefined();
  });
});

describe('start message', () => {
  it('without the options the keys are absent (byte-identical to before)', () => {
    const json = JSON.stringify(buildStartMessage(base));
    expect(json).not.toContain('endpoint_sensitivity');
    expect(json).not.toContain('endpoint_latency_adjustment_level');
    expect(JSON.stringify(buildStartMessage({ ...base, endpointSensitivity: undefined, endpointLatencyLevel: undefined }))).toBe(json);
  });

  it('with the options both keys are sent as numbers', () => {
    const m = buildStartMessage({ ...base, endpointSensitivity: -0.3, endpointLatencyLevel: 0 });
    expect(m).toMatchObject({ endpoint_sensitivity: -0.3, endpoint_latency_adjustment_level: 0, enable_endpoint_detection: true });
  });
});

describe('SonioxSttProvider sends the configured endpoint options', () => {
  let fake: FakeSoniox;
  beforeEach(async () => {
    fake = await FakeSoniox.start();
  });
  afterEach(async () => {
    await fake.stop();
  });

  const handlers = { onPartial: () => undefined, onFinal: () => undefined, onClose: () => undefined };

  it('only when given', async () => {
    const opts: SttStreamOptions = { languageHints: ['en'], audio: AUDIO_FORMAT, maxEndpointDelayMs: 1000 };
    const plain = await new SonioxSttProvider({ apiKey: 'k-0123456789', wsUrl: fake.url, openSettleMs: 30 }).openStream(opts, handlers);
    const tuned = await new SonioxSttProvider({ apiKey: 'k-0123456789', wsUrl: fake.url, openSettleMs: 30, endpointSensitivity: -0.5, endpointLatencyLevel: 1 }).openStream(opts, handlers);
    const [first, second] = fake.texts.map((t) => JSON.parse(t as string) as Record<string, unknown>);
    expect('endpoint_sensitivity' in first!).toBe(false);
    expect('endpoint_latency_adjustment_level' in first!).toBe(false);
    expect(second).toMatchObject({ endpoint_sensitivity: -0.5, endpoint_latency_adjustment_level: 1 });
    plain.abort();
    tuned.abort();
  });
});

describe('STT_TURN_GAP_MS (assembler short-reply pause, ARCHITECTURE §17.4)', () => {
  it('parses: unset/invalid -> default, 0/off/false -> 0 (disabled), else 100..5000', () => {
    expect(parseSpeechEnv({}).turnGapMs).toBe(DEFAULT_TURN_GAP_MS);
    for (const off of ['0', 'off', 'OFF', 'false']) expect(parseSpeechEnv({ STT_TURN_GAP_MS: off }).turnGapMs).toBe(0);
    expect(parseSpeechEnv({ STT_TURN_GAP_MS: '900' }).turnGapMs).toBe(900);
    for (const bad of ['50', '9000', 'abc', '1.5']) expect(parseSpeechEnv({ STT_TURN_GAP_MS: bad }).turnGapMs).toBe(DEFAULT_TURN_GAP_MS);
  });

  describe('reaches the stream assembler', () => {
    let fake: FakeSoniox;
    beforeEach(async () => {
      fake = await FakeSoniox.start();
    });
    afterEach(async () => {
      await fake.stop();
    });

    const tok = (text: string, start: number, end: number, speaker: string) => ({ text, start_ms: start, end_ms: end, is_final: true, confidence: 0.9, language: 'en', speaker });
    const tokens = [tok('That', 0, 400, '1'), tok(' is', 400, 700, '1'), tok(' it', 700, 1300, '1'), tok(' yes', 2000, 2300, '2'), { text: '<end>', is_final: true }];

    async function speakersOfFinals(turnGapMs: number | undefined): Promise<Array<string | undefined>> {
      const finals: SttFinalEvent[] = [];
      const provider = new SonioxSttProvider({ apiKey: 'k-0123456789', wsUrl: fake.url, openSettleMs: 30, ...(turnGapMs !== undefined ? { turnGapMs } : {}) });
      const stream = await provider.openStream(
        { languageHints: ['en'], audio: AUDIO_FORMAT, maxEndpointDelayMs: 1000, diarization: true },
        { onPartial: () => undefined, onFinal: (e) => finals.push(e), onClose: () => undefined },
      );
      fake.sendJson({ tokens });
      await waitUntil(() => finals.length > 0);
      await new Promise((r) => setTimeout(r, 30));
      stream.abort();
      return finals.map((f) => f.speaker);
    }

    it('default splits the short answer off; 0 keeps the old behaviour', async () => {
      expect(await speakersOfFinals(undefined)).toEqual(['1', '2']);
      expect(await speakersOfFinals(0)).toEqual(['1']);
    });
  });
});
