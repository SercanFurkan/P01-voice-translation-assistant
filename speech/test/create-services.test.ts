import { describe, expect, it } from 'vitest';
import { SonioxSttProvider } from '../src/stt/soniox/provider';
import * as speech from '../src/index';
import { MockLiveNotesUpdater, MockNotesGenerator, MockNotesTranslator, MockSttProvider, MockTranslator, createSpeechServices, isProviderError } from '../src/index';

describe('package exports', () => {
  it('exports exactly the documented public API', () => {
    expect(Object.keys(speech).sort()).toEqual(
      [
        'MockLiveNotesUpdater',
        'MockNotesGenerator',
        'MockNotesTranslator',
        'MockSttProvider',
        'MockTranslator',
        'createSpeechServices',
        'isProviderError',
      ].sort(),
    );
    expect(typeof isProviderError).toBe('function');
  });
});

describe('createSpeechServices selection', () => {
  it('no keys -> everything mock', () => {
    const s = createSpeechServices({});
    expect(s.stt).toBeInstanceOf(MockSttProvider);
    expect(s.translator).toBeInstanceOf(MockTranslator);
    expect(s.notes).toBeInstanceOf(MockNotesGenerator);
    expect(s.liveNotes).toBeInstanceOf(MockLiveNotesUpdater);
    expect(s.notesTranslator).toBeInstanceOf(MockNotesTranslator);
    expect(s.modes).toEqual({
      stt: { provider: 'mock', mode: 'mock' },
      translator: { model: 'mock-translator', mode: 'mock' },
      notes: { model: 'mock', mode: 'mock' },
      liveNotes: { model: 'mock', mode: 'mock', enabled: true },
    });
  });

  it('LIVE_NOTES=false disables live notes in modes (default is on)', () => {
    expect(createSpeechServices({ LIVE_NOTES: 'false' }).modes.liveNotes.enabled).toBe(false);
    expect(createSpeechServices({ LIVE_NOTES: '0' }).modes.liveNotes.enabled).toBe(false);
    expect(createSpeechServices({ LIVE_NOTES: 'true' }).modes.liveNotes.enabled).toBe(true);
    expect(createSpeechServices({ LIVE_NOTES: '' }).modes.liveNotes.enabled).toBe(true);
  });

  it('empty-string keys (copied .env.example) -> mock', () => {
    const s = createSpeechServices({ SONIOX_API_KEY: '', ANTHROPIC_API_KEY: '', MOCK_MODE: 'false' });
    expect(s.modes.stt.mode).toBe('mock');
    expect(s.modes.translator.mode).toBe('mock');
  });

  it('SONIOX_API_KEY alone -> real STT (no network at construction), LLM services stay mock', () => {
    const s = createSpeechServices({ SONIOX_API_KEY: 'k-soniox' });
    expect(s.stt).toBeInstanceOf(SonioxSttProvider);
    expect(s.modes.stt).toEqual({ provider: 'soniox', mode: 'real' });
    expect(s.modes.translator.mode).toBe('mock');
    expect(JSON.stringify(s.modes)).not.toContain('k-soniox');
  });

  it('MOCK_MODE=true forces mock even when keys are set', () => {
    const s = createSpeechServices({ MOCK_MODE: 'true', SONIOX_API_KEY: 'k1', ANTHROPIC_API_KEY: 'k2' });
    expect(s.modes.stt.mode).toBe('mock');
    expect(s.modes.translator.mode).toBe('mock');
    expect(s.modes.notes.mode).toBe('mock');
    expect(s.modes.liveNotes.mode).toBe('mock');
  });

  it('MOCK_FAULTS reach the mocks', async () => {
    const s = createSpeechServices({ MOCK_MODE: 'true', MOCK_FAULTS: '{"sttOpenError":"STT_AUTH_FAILED"}' });
    await expect(
      s.stt.openStream(
        { languageHints: ['tr'], audio: { encoding: 'pcm_s16le', sampleRate: 16000, channels: 1 }, maxEndpointDelayMs: 1000 },
        { onPartial() {}, onFinal() {}, onClose() {} },
      ),
    ).rejects.toMatchObject({ code: 'STT_AUTH_FAILED' });
  });

  it('invalid MOCK_FAULTS fails loudly', () => {
    expect(() => createSpeechServices({ MOCK_FAULTS: '{bad' })).toThrow(/MOCK_FAULTS/);
  });
});

describe('createSpeechServices with real LLM services', () => {
  it('ANTHROPIC_API_KEY (no network at construction) -> real translator with env model', async () => {
    const { ClaudeTranslator } = await import('../src/translate/claude-translator');
    const { ClaudeNotesGenerator } = await import('../src/notes/claude-notes-generator');
    const { ClaudeLiveNotesUpdater } = await import('../src/notes/claude-live-notes');
    const { ClaudeNotesTranslator } = await import('../src/notes/claude-notes-translator');
    const s = createSpeechServices({ ANTHROPIC_API_KEY: 'sk-anthropic-test', ANTHROPIC_TRANSLATION_MODEL: 'haiku-x', ANTHROPIC_SUMMARY_MODEL: 'opus-x', ANTHROPIC_LIVE_NOTES_MODEL: 'live-x' });
    expect(s.translator).toBeInstanceOf(ClaudeTranslator);
    expect(s.modes.translator).toEqual({ model: 'haiku-x', mode: 'real' });
    expect(s.notes).toBeInstanceOf(ClaudeNotesGenerator);
    expect(s.modes.notes).toEqual({ model: 'opus-x', mode: 'real' });
    expect(s.notesTranslator).toBeInstanceOf(ClaudeNotesTranslator);
    expect(s.notesTranslator.model).toBe('haiku-x');
    expect(s.liveNotes).toBeInstanceOf(ClaudeLiveNotesUpdater);
    expect(s.modes.liveNotes).toEqual({ model: 'live-x', mode: 'real', enabled: true });
    expect(JSON.stringify(s.modes)).not.toContain('sk-anthropic-test');
  });

  it('MOCK_MODE=true overrides keys', () => {
    const mock = createSpeechServices({ SONIOX_API_KEY: 'a', ANTHROPIC_API_KEY: 'b', MOCK_MODE: 'true' });
    expect(mock.modes.stt.mode).toBe('mock');
    expect(mock.modes.translator.mode).toBe('mock');
  });
});
