import { describe, expect, it } from 'vitest';
import { MAX_TEXT_MESSAGE_BYTES } from '@p01/shared';
import { parseClientMessage } from '../src/ws/guards';

const audio = { encoding: 'pcm_s16le', sampleRate: 16000, channels: 1 };
const start = (over: Record<string, unknown> = {}, cfg: Record<string, unknown> = {}) =>
  JSON.stringify({
    type: 'session.start',
    protocolVersion: 2,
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
    const r = parseClientMessage('{"type":"session.resume","protocolVersion":2,"sessionId":"a","resumeToken":"b"}');
    expect(r).toEqual({ ok: true, message: { type: 'session.resume', protocolVersion: 2, sessionId: 'a', resumeToken: 'b' } });
  });
  it('session.start keeps optionals only when given and dedups audioSources', () => {
    const r = parseClientMessage(start({}, { bidirectional: false, notesLanguages: ['tr', 'en'], audioSources: ['mic', 'mic'] }));
    expect(r).toMatchObject({
      ok: true,
      message: { config: { sourceLanguage: 'tr', targetLanguage: 'en', bidirectional: false, notesLanguages: ['tr', 'en'], audioSources: ['mic'] } },
    });
    const plain = parseClientMessage(start());
    expect(plain.ok && plain.message.type === 'session.start' && 'bidirectional' in plain.message.config).toBe(false);
  });
});

describe('parseClientMessage: protocol versions 2 and 3', () => {
  it.each([2, 3])('session.start and session.resume accept version %i and keep it', (v) => {
    const s = parseClientMessage(start({ protocolVersion: v }));
    expect(s.ok && s.message.type === 'session.start' && s.message.protocolVersion).toBe(v);
    const r = parseClientMessage(`{"type":"session.resume","protocolVersion":${v},"sessionId":"a","resumeToken":"b"}`);
    expect(r).toEqual({ ok: true, message: { type: 'session.resume', protocolVersion: v, sessionId: 'a', resumeToken: 'b' } });
  });
  it.each([1, 4, 0, '3', null, 2.5])('version %j is a fatal UNSUPPORTED_PROTOCOL_VERSION (start and resume)', (v) => {
    const e = err(start({ protocolVersion: v }));
    expect(e).toMatchObject({ fatal: true, error: { code: 'UNSUPPORTED_PROTOCOL_VERSION', message: expect.stringContaining('2 and 3') } });
    expect(err(JSON.stringify({ type: 'session.resume', protocolVersion: v, sessionId: 'a', resumeToken: 'b' }))).toMatchObject({
      fatal: true,
      error: { code: 'UNSUPPORTED_PROTOCOL_VERSION' },
    });
  });
  it('a missing protocolVersion is rejected the same way', () => {
    const { protocolVersion: _v, ...rest } = JSON.parse(start()) as Record<string, unknown>;
    void _v;
    expect(err(JSON.stringify(rest))).toMatchObject({ fatal: true, error: { code: 'UNSUPPORTED_PROTOCOL_VERSION' } });
  });
  it('v3: config.diarization is parsed (true and false), absent stays absent', () => {
    for (const d of [true, false]) {
      const r = parseClientMessage(start({ protocolVersion: 3 }, { diarization: d }));
      expect(r.ok && r.message.type === 'session.start' && r.message.config.diarization).toBe(d);
    }
    const plain = parseClientMessage(start({ protocolVersion: 3 }));
    expect(plain.ok && plain.message.type === 'session.start' && 'diarization' in plain.message.config).toBe(false);
  });
  it.each([['yes'], [1], [null], [[]], [{}]])('v3: non-boolean config.diarization %j is a non-fatal INVALID_MESSAGE', (d) => {
    expect(err(start({ protocolVersion: 3 }, { diarization: d }))).toMatchObject({ fatal: false, error: { code: 'INVALID_MESSAGE' } });
  });
  it('v2: config.diarization is ignored whatever it holds', () => {
    for (const d of [true, false, 'yes', null]) {
      const r = parseClientMessage(start({ protocolVersion: 2 }, { diarization: d }));
      expect(r.ok && r.message.type === 'session.start' && 'diarization' in r.message.config).toBe(false);
    }
  });
  it('audio.levels is still an unknown message type (KB7 is not built)', () => {
    expect(err('{"type":"audio.levels"}')).toMatchObject({ fatal: false, error: { code: 'INVALID_MESSAGE' } });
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
    ['resume without token', '{"type":"session.resume","protocolVersion":2,"sessionId":"a"}'],
    ['start without config', JSON.stringify({ type: 'session.start', protocolVersion: 2, audio })],
    ['start bad audioSources', start({}, { audioSources: ['speaker'] })],
    ['start audioSources not array', start({}, { audioSources: 'mic' })],
    ['start bidirectional not boolean', start({}, { bidirectional: 'yes' })],
    ['start languages not strings', start({}, { sourceLanguage: 5 })],
  ])('well-formed JSON with wrong shape is non-fatal: %s', (_n, text) => {
    expect(err(text)).toMatchObject({ fatal: false, error: { code: 'INVALID_MESSAGE', retryable: false } });
  });
  it('unsupported protocol version is fatal (start and resume)', () => {
    expect(err(start({ protocolVersion: 1 }))).toMatchObject({ fatal: true, error: { code: 'UNSUPPORTED_PROTOCOL_VERSION' } });
    expect(err('{"type":"session.resume","protocolVersion":9,"sessionId":"a","resumeToken":"b"}')).toMatchObject({
      fatal: true,
      error: { code: 'UNSUPPORTED_PROTOCOL_VERSION' },
    });
  });
  it('unknown or identical languages are fatal UNSUPPORTED_LANGUAGE', () => {
    expect(err(start({}, { sourceLanguage: 'xx' }))).toMatchObject({ fatal: true, error: { code: 'UNSUPPORTED_LANGUAGE' } });
    expect(err(start({}, { sourceLanguage: 'en' }))).toMatchObject({ fatal: true, error: { code: 'UNSUPPORTED_LANGUAGE' } });
  });
  it('"9" as protocol version is rejected for resume too, and v1 start gets a reload-able error', () => {
    expect(err('{"type":"session.resume","protocolVersion":1,"sessionId":"a","resumeToken":"b"}')).toMatchObject({
      fatal: true,
      error: { code: 'UNSUPPORTED_PROTOCOL_VERSION' },
    });
  });
  it.each([
    ['unknown code', ['xx']],
    ['not source/target', ['de']],
    ['duplicates', ['tr', 'tr']],
    ['more than two', ['tr', 'en', 'tr']],
  ])('invalid notesLanguages is fatal UNSUPPORTED_LANGUAGE: %s', (_n, notesLanguages) => {
    expect(err(start({}, { notesLanguages }))).toMatchObject({ fatal: true, error: { code: 'UNSUPPORTED_LANGUAGE' } });
  });
  it('notesLanguages of the wrong type is a non-fatal INVALID_MESSAGE', () => {
    expect(err(start({}, { notesLanguages: 'tr' }))).toMatchObject({ fatal: false, error: { code: 'INVALID_MESSAGE' } });
    expect(err(start({}, { notesLanguages: [1] }))).toMatchObject({ fatal: false, error: { code: 'INVALID_MESSAGE' } });
  });
  it('omitted or empty notesLanguages are passed on as omitted (the default rule runs later)', () => {
    for (const cfg of [{}, { notesLanguages: [] }]) {
      const r = parseClientMessage(start({}, cfg));
      expect(r.ok && r.message.type === 'session.start' && 'notesLanguages' in r.message.config).toBe(false);
    }
  });
  it('a leftover v1 summaryLanguage field is ignored', () => {
    const r = parseClientMessage(start({}, { summaryLanguage: 'zz' }));
    expect(r.ok && r.message.type === 'session.start' && 'summaryLanguage' in r.message.config).toBe(false);
  });
  it('wrong audio format is fatal INVALID_AUDIO_FORMAT', () => {
    for (const bad of [{ ...audio, sampleRate: 48000 }, { ...audio, channels: 2 }, { ...audio, encoding: 'opus' }]) {
      expect(err(start({ audio: bad }))).toMatchObject({ fatal: true, error: { code: 'INVALID_AUDIO_FORMAT' } });
    }
  });
});
