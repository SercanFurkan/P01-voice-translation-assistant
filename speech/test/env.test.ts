import { describe, expect, it } from 'vitest';
import { DEFAULTS, parseMockFaults, parseSpeechEnv } from '../src/env';

describe('parseSpeechEnv', () => {
  it('applies defaults on an empty env', () => {
    const cfg = parseSpeechEnv({});
    expect(cfg.mockMode).toBe(false);
    expect(cfg.mockFaults).toEqual({});
    expect(cfg.sonioxApiKey).toBeUndefined();
    expect(cfg.anthropicApiKey).toBeUndefined();
    expect(cfg.sonioxModel).toBe('stt-rt-v6');
    expect(cfg.translationModel).toBe('claude-haiku-5-5');
    expect(cfg.summaryModel).toBe('claude-opus-5-5');
    expect(cfg.summaryEffort).toBe('medium');
    expect(cfg.maxEndpointDelayMs).toBe(DEFAULTS.maxEndpointDelayMs);
    expect(cfg.translationTimeoutMs).toBe(4000);
    expect(cfg.summaryTimeoutMs).toBe(240000);
    expect(cfg.liveNotes).toBe(true);
    expect(cfg.liveNotesModel).toBe('claude-haiku-5-5');
    expect(cfg.liveNotesTimeoutMs).toBe(30000);
    expect(cfg.notesTranslationTimeoutMs).toBe(30000);
  });

  it('treats empty-string keys (as in .env templates) as missing', () => {
    const cfg = parseSpeechEnv({ SONIOX_API_KEY: '', ANTHROPIC_API_KEY: '   ' });
    expect(cfg.sonioxApiKey).toBeUndefined();
    expect(cfg.anthropicApiKey).toBeUndefined();
  });

  it('parses MOCK_MODE variants', () => {
    expect(parseSpeechEnv({ MOCK_MODE: 'true' }).mockMode).toBe(true);
    expect(parseSpeechEnv({ MOCK_MODE: '1' }).mockMode).toBe(true);
    expect(parseSpeechEnv({ MOCK_MODE: 'TRUE' }).mockMode).toBe(true);
    expect(parseSpeechEnv({ MOCK_MODE: 'false' }).mockMode).toBe(false);
    expect(parseSpeechEnv({ MOCK_MODE: '' }).mockMode).toBe(false);
  });

  it('reads overrides and falls back on invalid numbers / effort', () => {
    const cfg = parseSpeechEnv({
      STT_MAX_ENDPOINT_DELAY_MS: '700',
      TRANSLATION_TIMEOUT_MS: 'abc',
      SUMMARY_TIMEOUT_MS: '60000',
      SUMMARY_EFFORT: 'HIGH',
      ANTHROPIC_TRANSLATION_MODEL: 'my-model',
    });
    expect(cfg.maxEndpointDelayMs).toBe(700);
    expect(cfg.translationTimeoutMs).toBe(4000);
    expect(cfg.summaryTimeoutMs).toBe(60000);
    expect(cfg.summaryEffort).toBe('high');
    expect(cfg.translationModel).toBe('my-model');
    expect(parseSpeechEnv({ SUMMARY_EFFORT: 'xhigh' }).summaryEffort).toBe('medium');
    expect(parseSpeechEnv({ STT_MAX_ENDPOINT_DELAY_MS: '100' }).maxEndpointDelayMs).toBe(1000);
  });
});

describe('notes env vars', () => {
  it('parses overrides with ranges and falls back on invalid values', () => {
    const cfg = parseSpeechEnv({
      LIVE_NOTES: 'false',
      ANTHROPIC_LIVE_NOTES_MODEL: 'live-x',
      LIVE_NOTES_TIMEOUT_MS: '5000',
      NOTES_TRANSLATION_TIMEOUT_MS: '12345',
    });
    expect(cfg).toMatchObject({
      liveNotes: false,
      liveNotesModel: 'live-x',
      liveNotesTimeoutMs: 5000,
      notesTranslationTimeoutMs: 12345,
    });
    const bad = parseSpeechEnv({ LIVE_NOTES: 'maybe', LIVE_NOTES_TIMEOUT_MS: '5', NOTES_TRANSLATION_TIMEOUT_MS: 'x' });
    expect(bad.liveNotes).toBe(true);
    expect(bad.liveNotesTimeoutMs).toBe(30000);
    expect(bad.notesTranslationTimeoutMs).toBe(30000);
  });
});

describe('parseMockFaults', () => {
  it('returns {} for empty/undefined', () => {
    expect(parseMockFaults(undefined)).toEqual({});
    expect(parseMockFaults('')).toEqual({});
  });
  it('parses valid faults and ignores unknown keys', () => {
    expect(
      parseMockFaults('{"sttDropAfterMs":5000,"translateFailEvery":3,"sttOpenError":"STT_AUTH_FAILED","x":1}'),
    ).toEqual({ sttDropAfterMs: 5000, translateFailEvery: 3, sttOpenError: 'STT_AUTH_FAILED' });
  });
  it('parses the notes faults', () => {
    expect(
      parseMockFaults(
        '{"notesError":"NOTES_FAILED","notesDelayMs":500,"liveNotesError":"NOTES_TIMEOUT","liveNotesFailEvery":2,"notesTranslateError":"NOTES_TRANSLATION_FAILED"}',
      ),
    ).toEqual({
      notesError: 'NOTES_FAILED',
      notesDelayMs: 500,
      liveNotesError: 'NOTES_TIMEOUT',
      liveNotesFailEvery: 2,
      notesTranslateError: 'NOTES_TRANSLATION_FAILED',
    });
  });
  it('throws on malformed input', () => {
    expect(() => parseMockFaults('{oops')).toThrow(/MOCK_FAULTS is not valid JSON/);
    expect(() => parseMockFaults('[1]')).toThrow(/JSON object/);
    expect(() => parseMockFaults('{"sttDropAfterMs":"5"}')).toThrow(/sttDropAfterMs/);
    expect(() => parseMockFaults('{"notesError":"NOT_A_CODE"}')).toThrow(/notesError/);
    expect(() => parseMockFaults('{"summaryError":"NOTES_FAILED"}')).toThrow(/summaryError/);
    expect(() => parseMockFaults('{"liveNotesFailEvery":"2"}')).toThrow(/liveNotesFailEvery/);
    expect(() => parseMockFaults('{"translateDelayMs":-1}')).toThrow(/translateDelayMs/);
  });
});
