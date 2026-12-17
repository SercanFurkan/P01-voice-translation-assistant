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

  it('parses POST_DIARIZATION (default = DIARIZATION) and its limits (ARCHITECTURE §17.13)', () => {
    expect(parseConfig({}).postDiarization).toBe(false);
    expect(parseConfig({ DIARIZATION: 'true' }).postDiarization).toBe(true);
    expect(parseConfig({ DIARIZATION: 'true', POST_DIARIZATION: 'false' }).postDiarization).toBe(false);
    expect(parseConfig({ POST_DIARIZATION: 'true' }).postDiarization).toBe(true);
    expect(parseConfig({}).postDiarizationTimeoutMs).toBe(90_000);
    expect(parseConfig({}).postDiarizationMaxMinutes).toBe(180);
    expect(parseConfig({ POST_DIARIZATION_TIMEOUT_MS: '5000', POST_DIARIZATION_MAX_MINUTES: '60' })).toMatchObject({
      postDiarizationTimeoutMs: 5000,
      postDiarizationMaxMinutes: 60,
    });
    expect(() => parseConfig({ POST_DIARIZATION: 'maybe' })).toThrow(ConfigError);
    expect(() => parseConfig({ POST_DIARIZATION_MAX_MINUTES: '301' })).toThrow(ConfigError);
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

describe('integrations config (ARCHITECTURE §18.2)', () => {
  const key64 = Buffer.alloc(32, 7).toString('base64');
  const keyHex = Buffer.alloc(32, 7).toString('hex');

  it('is disabled by default, without values in the reason', () => {
    const c = parseConfig({}).integrations;
    expect(c.enabled).toBe(false);
    expect(c.encryptionKey).toBeNull();
    expect(c.disabledReason).toBe('TOKEN_ENCRYPTION_KEY missing or invalid');
  });

  it('accepts a base64 or hex key and decodes 32 bytes', () => {
    for (const k of [key64, keyHex]) {
      const c = parseConfig({ TOKEN_ENCRYPTION_KEY: k, OAUTH_REDIRECT_BASE_URL: 'http://localhost:8787/' }).integrations;
      expect(c.enabled).toBe(true);
      expect(c.encryptionKey).toEqual(Buffer.alloc(32, 7));
      expect(c.redirectBaseUrl).toBe('http://localhost:8787');
    }
  });

  it.each(['short', 'x'.repeat(44), Buffer.alloc(31, 1).toString('base64'), 'g'.repeat(64)])('rejects an invalid key (%#)', (k) => {
    const c = parseConfig({ TOKEN_ENCRYPTION_KEY: k, OAUTH_REDIRECT_BASE_URL: 'http://localhost:8787' }).integrations;
    expect(c.enabled).toBe(false);
    expect(JSON.stringify(c)).not.toContain(k);
  });

  it('falls back to PUBLIC_BASE_URL and is disabled when both are empty', () => {
    expect(parseConfig({ TOKEN_ENCRYPTION_KEY: key64, PUBLIC_BASE_URL: 'https://x.example' }).integrations.redirectBaseUrl).toBe('https://x.example');
    const c = parseConfig({ TOKEN_ENCRYPTION_KEY: key64 }).integrations;
    expect(c.enabled).toBe(false);
    expect(c.disabledReason).toBe('OAUTH_REDIRECT_BASE_URL missing');
  });

  it.each(['not a url', 'ftp://x.example', 'localhost:8787', '//x'])('an invalid OAUTH_REDIRECT_BASE_URL (%s) disables integrations and names the variable only', (bad) => {
    const c = parseConfig({ TOKEN_ENCRYPTION_KEY: key64, OAUTH_REDIRECT_BASE_URL: bad }).integrations;
    expect(c.enabled).toBe(false);
    expect(c.disabledReason).toBe('OAUTH_REDIRECT_BASE_URL is not a valid http(s) URL');
    expect(c.disabledReason).not.toContain(bad);
  });

  it('an invalid PUBLIC_BASE_URL used as the fallback names PUBLIC_BASE_URL', () => {
    const c = parseConfig({ TOKEN_ENCRYPTION_KEY: key64, PUBLIC_BASE_URL: 'nope' }).integrations;
    expect(c.enabled).toBe(false);
    expect(c.disabledReason).toBe('PUBLIC_BASE_URL is not a valid http(s) URL');
  });

  it('a provider is available only with both client id and secret', () => {
    const c = parseConfig({ NOTION_CLIENT_ID: 'id', GOOGLE_OAUTH_CLIENT_ID: 'g', GOOGLE_OAUTH_CLIENT_SECRET: 's' }).integrations;
    expect(c.notion).toBeNull();
    expect(c.google).toEqual({ clientId: 'g', clientSecret: 's' });
  });
});


describe('sharing config (ARCHITECTURE §19.2)', () => {
  it('email is disabled by default and limits default to 10/h and 50/day', () => {
    const c = parseConfig({}).sharing;
    expect(c).toMatchObject({ emailEnabled: false, smtpUrl: null, emailRatePerHour: 10, emailRatePerDay: 50, emailDisabledReason: null });
  });

  it('SMTP_URL + EMAIL_FROM enable email; limits are configurable', () => {
    const c = parseConfig({ SMTP_URL: 'smtp://u:p@smtp.example.com:587', EMAIL_FROM: 'Minuvo <n@example.com>', EMAIL_RATE_LIMIT_PER_HOUR: '3', EMAIL_RATE_LIMIT_PER_DAY: '7' }).sharing;
    expect(c).toMatchObject({ emailEnabled: true, smtpUrl: 'smtp://u:p@smtp.example.com:587', emailFrom: 'Minuvo <n@example.com>', emailRatePerHour: 3, emailRatePerDay: 7 });
  });

  it.each([
    [{ SMTP_URL: 'smtp://u:p@smtp.example.com' }, 'EMAIL_FROM missing'],
    [{ SMTP_URL: 'http://smtp.example.com', EMAIL_FROM: 'a@b.c' }, 'SMTP_URL is not a valid smtp(s) URL'],
    [{ SMTP_URL: 'not a url with secret-pass', EMAIL_FROM: 'a@b.c' }, 'SMTP_URL is not a valid smtp(s) URL'],
  ])('disables email with a reason that names the variable only (%j)', (env, reason) => {
    const c = parseConfig(env).sharing;
    expect(c.emailEnabled).toBe(false);
    expect(c.emailDisabledReason).toBe(reason);
    expect(c.smtpUrl).toBeNull();
  });

  it.each(['0', 'x', '10001'])('rejects an invalid rate limit (%s)', (v) => {
    expect(() => parseConfig({ EMAIL_RATE_LIMIT_PER_HOUR: v })).toThrow(ConfigError);
  });
});

describe('storage config (ARCHITECTURE §20.14)', () => {
  it('defaults to db and no retention', () => {
    const c = parseConfig({});
    expect(c.storageBackend).toBe('db');
    expect(c.sessionRetentionDays).toBeNull();
  });

  it.each([['files', 'files'], ['db', 'db'], [' FILES ', 'files'], ['', 'db']])('STORAGE_BACKEND %j -> %s', (v, want) => {
    expect(parseConfig({ STORAGE_BACKEND: v }).storageBackend).toBe(want);
  });

  it('rejects an unknown STORAGE_BACKEND naming the variable, not the value', () => {
    expect.assertions(2);
    try {
      parseConfig({ STORAGE_BACKEND: 'postgres' });
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      expect((e as ConfigError).message).toContain('STORAGE_BACKEND');
    }
  });

  it.each([['', null], ['0', null], ['1', 1], ['30', 30], ['3650', 3650]])('SESSION_RETENTION_DAYS %j -> %s', (v, want) => {
    expect(parseConfig({ SESSION_RETENTION_DAYS: v }).sessionRetentionDays).toBe(want);
  });

  it.each(['-1', '3651', '1.5', 'abc', '1e2', '0x10', '+5', '1_0', '30 days'])('rejects SESSION_RETENTION_DAYS=%s', (v) => {
    expect(() => parseConfig({ SESSION_RETENTION_DAYS: v })).toThrow(/SESSION_RETENTION_DAYS/);
  });
});

const SAFE_PROD = {
  NODE_ENV: 'production',
  AUTH_REQUIRED: 'true',
  SONIOX_API_KEY: 'soniox-dummy-key-value',
  ANTHROPIC_API_KEY: 'anthropic-dummy-key-value',
  PUBLIC_BASE_URL: 'https://app.example.com',
  ALLOWED_ORIGINS: 'https://app.example.com',
  TRUST_PROXY: 'loopback',
  DAILY_COST_LIMIT_USD: '50',
};

describe('parseConfig: going-online fields (§21.15)', () => {
  const p = (env: Record<string, string>) => parseConfig(env, { projectRoot: '/proj' });
  const msg = (env: Record<string, string>): string => {
    try {
      p(env);
    } catch (e) {
      return (e as Error).message;
    }
    return '';
  };

  it('has the documented defaults', () => {
    const c = p({});
    expect(c.production).toBe(false);
    expect(c.trustProxy).toEqual([]);
    expect(c.sessionLimit).toBe(5);
    expect(c.userSessionLimit).toBe(2);
    expect(c.userDailyMinutes).toBe(480);
    expect(c.wsConnectionsPerIp).toBe(20);
    expect(c.pairingRateLimitIpMax).toBe(10);
    expect(c.dailyCostLimitUsd).toBeNull();
    expect(c.metricsToken).toBeNull();
    expect(c.backupDir).toBe(resolve('/proj', 'data', 'backups'));
    expect(c.backupKeep).toBe(14);
  });

  it('parses NODE_ENV production only when it equals production', () => {
    expect(p({ ...SAFE_PROD, NODE_ENV: ' Production ' }).production).toBe(true);
    expect(p({ NODE_ENV: 'prod' }).production).toBe(false);
    expect(p({ NODE_ENV: '' }).production).toBe(false);
  });

  it('range-checks integers and names only the variable', () => {
    for (const [name, bad] of [
      ['SESSION_LIMIT', '0'],
      ['SESSION_LIMIT', '10001'],
      ['USER_SESSION_LIMIT', '101'],
      ['USER_DAILY_MINUTES', '10081'],
      ['WS_CONNECTIONS_PER_IP', '0'],
      ['PAIRING_RATE_LIMIT_IP_MAX', '10001'],
      ['BACKUP_KEEP', '366'],
    ] as const) {
      const m = msg({ [name]: bad });
      expect(m).toContain(name);
      expect(m).not.toContain(`=${bad}`);
    }
    expect(p({ USER_DAILY_MINUTES: '0' }).userDailyMinutes).toBeNull();
    expect(p({ USER_DAILY_MINUTES: '60' }).userDailyMinutes).toBe(60);
  });

  it('parses DAILY_COST_LIMIT_USD as a decimal with at most 2 places', () => {
    expect(p({ DAILY_COST_LIMIT_USD: '25' }).dailyCostLimitUsd).toBe(25);
    expect(p({ DAILY_COST_LIMIT_USD: '12.5' }).dailyCostLimitUsd).toBe(12.5);
    for (const bad of ['0', '0.00', '-1', '1.234', '1e3', 'abc', '100000.01', '.5']) {
      expect(msg({ DAILY_COST_LIMIT_USD: bad })).toContain('DAILY_COST_LIMIT_USD');
    }
  });

  it('requires METRICS_TOKEN of at least 32 chars without echoing it', () => {
    const short = 'short-secret-value';
    const m = msg({ METRICS_TOKEN: short });
    expect(m).toContain('METRICS_TOKEN');
    expect(m).not.toContain(short);
    const ok = 'a'.repeat(32);
    expect(p({ METRICS_TOKEN: ok }).metricsToken).toBe(ok);
  });

  it('parses TRUST_PROXY addresses, CIDRs and loopback', () => {
    expect(p({ TRUST_PROXY: '10.0.0.0/8, 2001:db8::1' }).trustProxy).toEqual(['10.0.0.0/8', '2001:db8::1']);
    expect(p({ TRUST_PROXY: 'loopback' }).trustProxy).toEqual(['127.0.0.0/8', '::1/128', '::ffff:127.0.0.0/104']);
    for (const bad of ['nope', '10.0.0.0/33', '::1/129', '1.2.3.4/', '1.2.3.4/x', '999.1.1.1', '10.0.0.1, bad']) {
      const m = msg({ TRUST_PROXY: bad });
      expect(m).toContain('TRUST_PROXY contains an invalid address');
    }
  });

  it('resolves BACKUP_DIR relative to the repo root', () => {
    expect(p({ BACKUP_DIR: 'bk' }).backupDir).toBe(resolve('/proj', 'bk'));
    expect(p({ BACKUP_DIR: '/abs/bk' }).backupDir).toBe('/abs/bk');
  });

  it('defaults REQUIRE_CONSENT to true in production even on loopback', () => {
    expect(p({ HOST: '127.0.0.1' }).requireConsent).toBe(false);
    expect(p({ ...SAFE_PROD, HOST: '127.0.0.1' }).requireConsent).toBe(true);
  });

  it('rejects METRICS_TOKEN with whitespace, naming only the variable', () => {
    const tok = `${'a'.repeat(20)} ${'b'.repeat(20)}`;
    const m = msg({ METRICS_TOKEN: tok });
    expect(m).toContain('METRICS_TOKEN must not contain whitespace');
    expect(m).not.toContain(tok);
  });

  it('reports base parse problems and production problems in ONE ConfigError', () => {
    let err: unknown;
    try {
      p({ NODE_ENV: 'production', SESSION_LIMIT: '0', MOCK_MODE: 'true' });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ConfigError);
    const joined = (err as ConfigError).problems.join('\n');
    expect(joined).toContain('SESSION_LIMIT');
    expect(joined).toContain('MOCK_MODE');
    expect(joined).toContain('AUTH_REQUIRED');
  });
});
