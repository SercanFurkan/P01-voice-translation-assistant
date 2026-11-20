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
    expect(c.logLevel).toBe('info');
    expect(c.mockMode).toBe(false);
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
