import { describe, expect, it } from 'vitest';
import { MAX_TARGET_LANGUAGES, type SessionConfigInput } from '@p01/shared';
import { resolveConfig } from '../src/session/session';
import { extraLanguagesFor } from '../src/session/translation-direction';
import { parseClientMessage } from '../src/ws/guards';

const audio = { encoding: 'pcm_s16le', sampleRate: 16000, channels: 1 };
const start = (cfg: Record<string, unknown> = {}, version = 3) =>
  JSON.stringify({
    type: 'session.start',
    protocolVersion: version,
    config: { sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['mic'], ...cfg },
    audio,
  });
const flags = { translatePartials: false, liveNotes: true, diarization: false };

describe('session.start extraTargetLanguages (ARCHITECTURE §22.1)', () => {
  it('MAX_TARGET_LANGUAGES is 3 (primary target + 2 extras)', () => {
    expect(MAX_TARGET_LANGUAGES).toBe(3);
  });

  it.each([[['de']], [['de', 'fr']]])('accepts %j on v3 and keeps the order', (extra) => {
    const r = parseClientMessage(start({ extraTargetLanguages: extra }));
    expect(r).toMatchObject({ ok: true, message: { config: { extraTargetLanguages: extra } } });
  });

  it('leaves the key out when absent or empty', () => {
    for (const cfg of [{}, { extraTargetLanguages: [] }]) {
      const r = parseClientMessage(start(cfg));
      expect(r.ok && r.message.type === 'session.start' && 'extraTargetLanguages' in r.message.config).toBe(false);
    }
  });

  it.each([
    ['a duplicate', ['de', 'de']],
    ['more than 2', ['de', 'fr', 'es']],
    ['the target language', ['en']],
    ['the source language', ['tr']],
    ['an unknown code', ['xx']],
  ])('%s is a fatal UNSUPPORTED_LANGUAGE', (_name, extra) => {
    const r = parseClientMessage(start({ extraTargetLanguages: extra }));
    expect(r).toMatchObject({ ok: false, fatal: true, error: { code: 'UNSUPPORTED_LANGUAGE' } });
  });

  it.each([['de'], [[1]], [{}]])('a non-array of strings (%j) is a non-fatal INVALID_MESSAGE', (value) => {
    const r = parseClientMessage(start({ extraTargetLanguages: value }));
    expect(r).toMatchObject({ ok: false, fatal: false, error: { code: 'INVALID_MESSAGE' } });
  });

  it('is ignored on a v2 start, whatever it holds', () => {
    for (const value of [['de'], ['en', 'en', 'en'], 'junk']) {
      const r = parseClientMessage(start({ extraTargetLanguages: value }, 2));
      expect(r.ok && r.message.type === 'session.start' && 'extraTargetLanguages' in r.message.config).toBe(false);
    }
  });

  it('notesLanguages may name an extra language (still at most 2)', () => {
    const ok = parseClientMessage(start({ extraTargetLanguages: ['de'], notesLanguages: ['tr', 'de'] }));
    expect(ok).toMatchObject({ ok: true, message: { config: { notesLanguages: ['tr', 'de'] } } });
    const without = parseClientMessage(start({ notesLanguages: ['tr', 'de'] }));
    expect(without).toMatchObject({ ok: false, fatal: true, error: { code: 'UNSUPPORTED_LANGUAGE' } });
    const three = parseClientMessage(start({ extraTargetLanguages: ['de'], notesLanguages: ['tr', 'en', 'de'] }));
    expect(three).toMatchObject({ ok: false, fatal: true });
  });
});

describe('translation.retry language', () => {
  const retry = (language: unknown, version: 2 | 3) => parseClientMessage(JSON.stringify({ type: 'translation.retry', segmentId: 'seg-000001', language }), version);

  it('v3 keeps a valid language and rejects a bad one', () => {
    expect(retry('de', 3)).toEqual({ ok: true, message: { type: 'translation.retry', segmentId: 'seg-000001', language: 'de' } });
    expect(retry('xx', 3)).toMatchObject({ ok: false, fatal: false, error: { code: 'INVALID_MESSAGE' } });
  });
  it('v2 ignores it (primary only)', () => {
    expect(retry('de', 2)).toEqual({ ok: true, message: { type: 'translation.retry', segmentId: 'seg-000001' } });
  });
});

describe('resolveConfig', () => {
  const input: SessionConfigInput = { sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['mic'] };

  it('stores the extras only when there are some', () => {
    expect(resolveConfig({ ...input, extraTargetLanguages: ['de', 'fr'] }, flags).extraTargetLanguages).toEqual(['de', 'fr']);
    expect('extraTargetLanguages' in resolveConfig({ ...input }, flags)).toBe(false);
    expect('extraTargetLanguages' in resolveConfig({ ...input, extraTargetLanguages: [] }, flags)).toBe(false);
  });

  it('refuses invalid extras even when the parser was bypassed', () => {
    for (const extra of [['de', 'de'], ['en'], ['tr'], ['de', 'fr', 'es']] as const) {
      expect(() => resolveConfig({ ...input, extraTargetLanguages: [...extra] }, flags)).toThrow(expect.objectContaining({ code: 'UNSUPPORTED_LANGUAGE' }));
    }
  });
});

describe('direction rule for extras', () => {
  const config = { extraTargetLanguages: ['de', 'fr'] as const };
  it('every extra except the detected language', () => {
    expect(extraLanguagesFor('tr', config as never)).toEqual(['de', 'fr']);
    expect(extraLanguagesFor('en', config as never)).toEqual(['de', 'fr']);
    expect(extraLanguagesFor('de', config as never)).toEqual(['fr']);
  });
  it('an unknown language gets all of them; no extras give none', () => {
    expect(extraLanguagesFor(null, config as never)).toEqual(['de', 'fr']);
    expect(extraLanguagesFor('tr', {})).toEqual([]);
  });
});
