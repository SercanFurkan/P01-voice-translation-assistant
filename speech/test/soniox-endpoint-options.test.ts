import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AUDIO_FORMAT, type SttStreamOptions } from '@p01/shared';
import { parseSpeechEnv } from '../src/env';
import { buildStartMessage } from '../src/stt/soniox/messages';
import { SonioxSttProvider } from '../src/stt/soniox/provider';
import { FakeSoniox } from './helpers/fake-soniox';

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
