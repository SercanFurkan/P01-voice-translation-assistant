import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ConfigError, loadDotEnv, parseConfig } from '../src/config';

describe('parseConfig', () => {
  it('works with an empty env (all defaults)', () => {
    const c = parseConfig({}, { projectRoot: '/proj' });
    expect(c.port).toBe(8787);
    expect(c.host).toBe('127.0.0.1');
    expect(c.dataDir).toBe(resolve('/proj', 'data'));
    expect(c.frontendDistDir).toBe(resolve('/proj', 'frontend', 'dist'));
    expect(c.resumeGraceMs).toBe(120_000);
    expect(c.maxSessionMinutes).toBe(240);
    expect(c.translationConcurrency).toBe(3);
    expect(c.translatePartials).toBe(false);
    expect(c.sttMaxEndpointDelayMs).toBe(1000);
    expect(c.notesTimeoutMs).toBe(240_000);
    expect(c.notesTranslationTimeoutMs).toBe(30_000);
    expect(c.liveNotes).toBe(true);
    expect(c.liveNotesIntervalMs).toBe(180_000);
    expect(c.liveNotesMinNewSegments).toBe(8);
    expect(c.liveNotesTimeoutMs).toBe(30_000);
    expect(c.logLevel).toBe('info');
    expect(c.mockMode).toBe(false);
    expect(c.diarization).toBe(false);
    expect(c.allowedOrigins).toContain('http://localhost:5173');
  });

  it('treats empty strings (like in .env.example) as unset', () => {
    const c = parseConfig({ PORT: '', DATA_DIR: '', MOCK_MODE: '', ALLOWED_ORIGINS: '' });
    expect(c.port).toBe(8787);
    expect(c.mockMode).toBe(false);
    expect(c.allowedOrigins.length).toBeGreaterThan(0);
  });

  it('allows the served loopback origin for a configured port by default', () => {
    expect(parseConfig({ PORT: '9173' }).allowedOrigins).toEqual(expect.arrayContaining([
      'http://localhost:9173',
      'http://127.0.0.1:9173',
      'http://[::1]:9173',
    ]));
  });

  it('parses overrides, absolute DATA_DIR and origin lists', () => {
    const c = parseConfig({
      PORT: '0',
      DATA_DIR: '/var/tmp/p01',
      MOCK_MODE: 'true',
      TRANSLATE_PARTIALS: '1',
      ALLOWED_ORIGINS: 'http://a.test/, http://b.test',
      LOG_LEVEL: 'DEBUG',
    });
    expect(c.port).toBe(0);
    expect(c.dataDir).toBe('/var/tmp/p01');
    expect(c.mockMode).toBe(true);
    expect(c.translatePartials).toBe(true);
    expect(c.allowedOrigins).toEqual(['http://a.test', 'http://b.test']);
    expect(c.logLevel).toBe('debug');
  });

  it('parses the live notes variables and enforces their ranges', () => {
    const c = parseConfig({ LIVE_NOTES: 'false', LIVE_NOTES_INTERVAL_MS: '1000', LIVE_NOTES_MIN_NEW_SEGMENTS: '1', SUMMARY_TIMEOUT_MS: '5000' });
    expect(c).toMatchObject({ liveNotes: false, liveNotesIntervalMs: 1000, liveNotesMinNewSegments: 1, notesTimeoutMs: 5000 });
    for (const bad of [{ LIVE_NOTES_INTERVAL_MS: '999' }, { LIVE_NOTES_INTERVAL_MS: '1800001' }, { LIVE_NOTES_MIN_NEW_SEGMENTS: '0' }, { LIVE_NOTES_MIN_NEW_SEGMENTS: '501' }, { LIVE_NOTES: 'maybe' }]) {
      expect(() => parseConfig(bad)).toThrow(ConfigError);
    }
  });

  it('parses DIARIZATION (default false, empty = unset, invalid values are reported)', () => {
    expect(parseConfig({}).diarization).toBe(false);
    expect(parseConfig({ DIARIZATION: '' }).diarization).toBe(false);
    expect(parseConfig({ DIARIZATION: 'true' }).diarization).toBe(true);
    expect(parseConfig({ DIARIZATION: '1' }).diarization).toBe(true);
    expect(parseConfig({ DIARIZATION: 'FALSE' }).diarization).toBe(false);
    expect(() => parseConfig({ DIARIZATION: 'yes' })).toThrow(ConfigError);
  });

  it('reports every invalid value without echoing it', () => {
    let err: unknown;
    try {
      parseConfig({ PORT: 'abc', LOG_LEVEL: 'loud', STT_MAX_ENDPOINT_DELAY_MS: '5', MOCK_MODE: 'maybe' });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ConfigError);
    const problems = (err as ConfigError).problems;
    expect(problems).toHaveLength(4);
    expect((err as ConfigError).message).not.toContain('abc');
    expect((err as ConfigError).message).not.toContain('maybe');
  });
});

describe('loadDotEnv', () => {
  let dir = '';
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    delete process.env.P01_TEST_FROM_DOTENV;
  });

  it('returns false and does nothing when the file is missing', () => {
    expect(loadDotEnv(join(tmpdir(), 'definitely-missing-p01.env'))).toBe(false);
  });

  it('loads values into process.env when the file exists', () => {
    dir = mkdtempSync(join(tmpdir(), 'p01-env-'));
    const file = join(dir, '.env');
    writeFileSync(file, 'P01_TEST_FROM_DOTENV=hello\n');
    expect(loadDotEnv(file)).toBe(true);
    expect(process.env.P01_TEST_FROM_DOTENV).toBe('hello');
  });
});

describe('PDF export settings', () => {
  it('defaults', () => {
    const c = parseConfig({});
    expect(c.pdfRenderTimeoutMs).toBe(20_000);
    expect(c.pdfChromiumPath).toBeNull();
    expect(c.pdfChromiumSandbox).toBe(true);
  });
  it('parses overrides; blank path means auto-detect', () => {
    const c = parseConfig({ PDF_RENDER_TIMEOUT_MS: '1000', PDF_CHROMIUM_PATH: ' /usr/bin/chromium ', PDF_CHROMIUM_SANDBOX: 'false' });
    expect(c).toMatchObject({ pdfRenderTimeoutMs: 1000, pdfChromiumPath: '/usr/bin/chromium', pdfChromiumSandbox: false });
    expect(parseConfig({ PDF_CHROMIUM_PATH: '  ' }).pdfChromiumPath).toBeNull();
  });
  it('enforces the timeout range and boolean syntax', () => {
    for (const bad of [{ PDF_RENDER_TIMEOUT_MS: '999' }, { PDF_RENDER_TIMEOUT_MS: '120001' }, { PDF_RENDER_TIMEOUT_MS: 'x' }, { PDF_CHROMIUM_SANDBOX: 'maybe' }]) {
      expect(() => parseConfig(bad)).toThrow(ConfigError);
    }
  });
});
