import { describe, expect, it } from 'vitest';
import { detectBrowser } from '../src/audio/browser';
import { loadSettings, saveSettings } from '../src/state/settings';

const md = { getUserMedia: () => undefined, getDisplayMedia: () => undefined };
const CHROME_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const FIREFOX_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:130.0) Gecko/20100101 Firefox/130.0';
const SAFARI_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15';
const CRIOS_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0.0.0 Mobile/15E148 Safari/604.1';

describe('detectBrowser', () => {
  it('desktop Chrome via userAgentData brands', () => {
    const r = detectBrowser(
      { userAgentData: { brands: [{ brand: 'Not.A/Brand' }, { brand: 'Chromium' }, { brand: 'Google Chrome' }], mobile: false }, mediaDevices: md },
      true,
    );
    expect(r).toEqual({ chromium: true, canCaptureMic: true, canCaptureTab: true, secureContext: true });
  });

  it('Edge via brands', () => {
    expect(
      detectBrowser({ userAgentData: { brands: [{ brand: 'Microsoft Edge' }], mobile: false }, mediaDevices: md }, true).canCaptureTab,
    ).toBe(true);
  });

  it('falls back to the UA string', () => {
    expect(detectBrowser({ userAgent: CHROME_UA, mediaDevices: md }, true).chromium).toBe(true);
    expect(detectBrowser({ userAgent: FIREFOX_UA, mediaDevices: md }, true).chromium).toBe(false);
    expect(detectBrowser({ userAgent: SAFARI_UA, mediaDevices: md }, true).chromium).toBe(false);
    expect(detectBrowser({ userAgent: CRIOS_UA, mediaDevices: md }, true).chromium).toBe(false);
  });

  it('Firefox / Safari are mic-only', () => {
    const r = detectBrowser({ userAgent: FIREFOX_UA, mediaDevices: md }, true);
    expect(r.canCaptureMic).toBe(true);
    expect(r.canCaptureTab).toBe(false);
  });

  it('Chromium on a phone has no tab capture', () => {
    const r = detectBrowser(
      { userAgentData: { brands: [{ brand: 'Chromium' }], mobile: true }, mediaDevices: { getUserMedia: () => undefined } },
      true,
    );
    expect(r.canCaptureTab).toBe(false);
    expect(r.canCaptureMic).toBe(true);
  });

  it('missing mediaDevices (insecure context) disables everything', () => {
    const r = detectBrowser({ userAgent: CHROME_UA }, false);
    expect(r).toEqual({ chromium: true, canCaptureMic: false, canCaptureTab: false, secureContext: false });
  });

  it('Chromium without getDisplayMedia', () => {
    expect(detectBrowser({ userAgent: CHROME_UA, mediaDevices: { getUserMedia: () => undefined } }, true).canCaptureTab).toBe(false);
  });
});

describe('settings storage', () => {
  function memory() {
    const data = new Map<string, string>();
    return {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
    };
  }

  it('round-trips', () => {
    const store = memory();
    saveSettings(
      { setup: { sourceLanguage: 'de', targetLanguage: 'en', bidirectional: false, mic: true, tab: true, notesLanguage: null } },
      store,
    );
    expect(loadSettings(store)).toEqual({
      setup: { sourceLanguage: 'de', targetLanguage: 'en', bidirectional: false, mic: true, tab: true, notesLanguage: null },
    });
  });

  it('falls back on missing, corrupt or invalid data', () => {
    const empty = { setup: null };
    expect(loadSettings(memory())).toEqual(empty);
    expect(loadSettings(null)).toEqual(empty);
    const bad = memory();
    bad.setItem('p01.settings.v1', '{nope');
    expect(loadSettings(bad)).toEqual(empty);
    const invalid = memory();
    invalid.setItem('p01.settings.v1', JSON.stringify({ setup: { sourceLanguage: 'xx', targetLanguage: 'en' } }));
    expect(loadSettings(invalid)).toEqual(empty);
  });

  it('keeps a valid notes language choice and drops an invalid one', () => {
    const store = memory();
    const base = { sourceLanguage: 'de', targetLanguage: 'en', bidirectional: true, mic: true, tab: false };
    store.setItem('p01.settings.v1', JSON.stringify({ setup: { ...base, notesLanguage: 'both' } }));
    expect(loadSettings(store).setup?.notesLanguage).toBe('both');
    store.setItem('p01.settings.v1', JSON.stringify({ setup: { ...base, notesLanguage: 'de' } }));
    expect(loadSettings(store).setup?.notesLanguage).toBe('de');
    store.setItem('p01.settings.v1', JSON.stringify({ setup: { ...base, notesLanguage: 'klingon' } }));
    expect(loadSettings(store).setup?.notesLanguage).toBeNull();
    store.setItem('p01.settings.v1', JSON.stringify({ setup: base }));
    expect(loadSettings(store).setup?.notesLanguage).toBeNull();
  });

  it('ignores a legacy stored fontSize and does not write it back', () => {
    const store = memory();
    store.setItem(
      'p01.settings.v1',
      JSON.stringify({ setup: { sourceLanguage: 'de', targetLanguage: 'en', bidirectional: true, mic: true, tab: false, notesLanguage: null }, fontSize: 'xlarge' }),
    );
    const loaded = loadSettings(store);
    expect(loaded).toEqual({ setup: { sourceLanguage: 'de', targetLanguage: 'en', bidirectional: true, mic: true, tab: false, notesLanguage: null } });
    saveSettings(loaded, store);
    expect(store.getItem('p01.settings.v1')).not.toContain('fontSize');
  });

  it('never throws when storage is broken', () => {
    expect(() =>
      saveSettings({ setup: null }, { setItem: () => { throw new Error('quota'); } }),
    ).not.toThrow();
    expect(
      loadSettings({ getItem: () => { throw new Error('denied'); } }),
    ).toEqual({ setup: null });
  });
});
