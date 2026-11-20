import { describe, expect, it } from 'vitest';
import { MAX_TEXT_MESSAGE_BYTES } from '@p01/shared';
import { parseClientMessage } from '../src/ws/guards';

const audio = { encoding: 'pcm_s16le', sampleRate: 16000, channels: 1 };
const start = (over: Record<string, unknown> = {}, cfg: Record<string, unknown> = {}) =>
  JSON.stringify({
    type: 'session.start',
    protocolVersion: 1,
    config: { sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['mic', 'tab'], ...cfg },
    audio,
    ...over,
  });

function err(text: string) {
  const r = parseClientMessage(text);
  if (r.ok) throw new Error('expected failure');
  return r;
}

describe('parseClientMessage: valid messages', () => {
  it('ping', () => {
    expect(parseClientMessage('{"type":"ping","t":123}')).toEqual({ ok: true, message: { type: 'ping', t: 123 } });
  });
  it('session.end and translation.retry', () => {
    expect(parseClientMessage('{"type":"session.end"}')).toEqual({ ok: true, message: { type: 'session.end' } });
    expect(parseClientMessage('{"type":"translation.retry","segmentId":"seg-000001"}')).toEqual({
      ok: true,
      message: { type: 'translation.retry', segmentId: 'seg-000001' },
    });
  });
  it('session.resume', () => {
    const r = parseClientMessage('{"type":"session.resume","protocolVersion":1,"sessionId":"a","resumeToken":"b"}');
    expect(r).toEqual({ ok: true, message: { type: 'session.resume', protocolVersion: 1, sessionId: 'a', resumeToken: 'b' } });
  });
  it('session.start keeps optionals only when given and dedups audioSources', () => {
    const r = parseClientMessage(start({}, { bidirectional: false, summaryLanguage: 'tr', audioSources: ['mic', 'mic'] }));
    expect(r).toMatchObject({
      ok: true,
      message: { config: { sourceLanguage: 'tr', targetLanguage: 'en', bidirectional: false, summaryLanguage: 'tr', audioSources: ['mic'] } },
    });
    const plain = parseClientMessage(start());
    expect(plain.ok && plain.message.type === 'session.start' && 'bidirectional' in plain.message.config).toBe(false);
  });
});

describe('parseClientMessage: failures', () => {
  it('invalid JSON is fatal', () => {
    expect(err('{nope')).toMatchObject({ fatal: true, error: { code: 'INVALID_MESSAGE' } });
  });
  it('oversized frame is fatal', () => {
    const big = JSON.stringify({ type: 'ping', t: 1, pad: 'x'.repeat(MAX_TEXT_MESSAGE_BYTES) });
    expect(err(big)).toMatchObject({ fatal: true, error: { code: 'INVALID_MESSAGE' } });
  });
  it.each([
    ['null', 'null'],
    ['array', '[]'],
    ['no type', '{"a":1}'],
    ['unknown type', '{"type":"hello"}'],
    ['bad ping', '{"type":"ping","t":"x"}'],
    ['retry without id', '{"type":"translation.retry"}'],
    ['resume without token', '{"type":"session.resume","protocolVersion":1,"sessionId":"a"}'],
    ['start without config', JSON.stringify({ type: 'session.start', protocolVersion: 1, audio })],
    ['start bad audioSources', start({}, { audioSources: ['speaker'] })],
    ['start audioSources not array', start({}, { audioSources: 'mic' })],
    ['start bidirectional not boolean', start({}, { bidirectional: 'yes' })],
    ['start languages not strings', start({}, { sourceLanguage: 5 })],
  ])('well-formed JSON with wrong shape is non-fatal: %s', (_n, text) => {
    expect(err(text)).toMatchObject({ fatal: false, error: { code: 'INVALID_MESSAGE', retryable: false } });
  });
  it('unsupported protocol version is fatal (start and resume)', () => {
    expect(err(start({ protocolVersion: 2 }))).toMatchObject({ fatal: true, error: { code: 'UNSUPPORTED_PROTOCOL_VERSION' } });
    expect(err('{"type":"session.resume","protocolVersion":9,"sessionId":"a","resumeToken":"b"}')).toMatchObject({
      fatal: true,
      error: { code: 'UNSUPPORTED_PROTOCOL_VERSION' },
    });
  });
  it('unknown or identical languages are fatal UNSUPPORTED_LANGUAGE', () => {
    expect(err(start({}, { sourceLanguage: 'xx' }))).toMatchObject({ fatal: true, error: { code: 'UNSUPPORTED_LANGUAGE' } });
    expect(err(start({}, { summaryLanguage: 'zz' }))).toMatchObject({ fatal: true, error: { code: 'UNSUPPORTED_LANGUAGE' } });
    expect(err(start({}, { sourceLanguage: 'en' }))).toMatchObject({ fatal: true, error: { code: 'UNSUPPORTED_LANGUAGE' } });
  });
  it('wrong audio format is fatal INVALID_AUDIO_FORMAT', () => {
    for (const bad of [{ ...audio, sampleRate: 48000 }, { ...audio, channels: 2 }, { ...audio, encoding: 'opus' }]) {
      expect(err(start({ audio: bad }))).toMatchObject({ fatal: true, error: { code: 'INVALID_AUDIO_FORMAT' } });
    }
  });
});
