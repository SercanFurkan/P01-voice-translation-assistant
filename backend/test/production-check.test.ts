import { describe, expect, it } from 'vitest';
import { ConfigError, DEV_EXTENSION_ORIGIN, parseConfig, type Env } from '../src/config';
import { checkProduction } from '../src/production-check';

const EXT = `chrome-extension://${'a'.repeat(32)}`;
const SAFE: Record<string, string> = {
  NODE_ENV: 'production',
  AUTH_REQUIRED: 'true',
  SONIOX_API_KEY: 'soniox-dummy-key-value',
  ANTHROPIC_API_KEY: 'anthropic-dummy-key-value',
  PUBLIC_BASE_URL: 'https://app.example.com',
  ALLOWED_ORIGINS: `https://app.example.com,${EXT}`,
  TRUST_PROXY: 'loopback',
  DAILY_COST_LIMIT_USD: '50',
  DATABASE_PATH: '/var/lib/minuvo/minuvo.db',
  SESSION_RETENTION_DAYS: '90',
  METRICS_TOKEN: 'm'.repeat(40),
};

const cfg = (env: Env) => parseConfig(env, { projectRoot: '/proj' });
/** Run the check directly (parseConfig would throw first). */
function check(env: Env) {
  return checkProduction(env, cfg({ ...env, NODE_ENV: 'development' }));
}
function problemsOf(overrides: Record<string, string | undefined>): string[] {
  const env: Record<string, string | undefined> = { ...SAFE, ...overrides };
  for (const k of Object.keys(env)) if (env[k] === undefined) delete env[k];
  return check(env as Env).problems;
}

describe('checkProduction', () => {
  it('passes a complete safe env without warnings', () => {
    const r = check(SAFE);
    expect(r.problems).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(() => cfg(SAFE)).not.toThrow();
  });

  const cases: Array<[string, Record<string, string | undefined>, string, string?]> = [
    ['P1', { MOCK_MODE: 'true' }, 'MOCK_MODE'],
    ['P2 unset', { AUTH_REQUIRED: undefined }, 'AUTH_REQUIRED'],
    ['P2 false', { AUTH_REQUIRED: 'false' }, 'AUTH_REQUIRED'],
    ['P3 soniox', { SONIOX_API_KEY: ' ' }, 'SONIOX_API_KEY'],
    ['P3 anthropic', { ANTHROPIC_API_KEY: undefined }, 'ANTHROPIC_API_KEY'],
    ['P4 missing', { PUBLIC_BASE_URL: undefined }, 'PUBLIC_BASE_URL'],
    ['P4 http', { PUBLIC_BASE_URL: 'http://app.example.com' }, 'PUBLIC_BASE_URL', 'http://app.example.com'],
    ['P4 path', { PUBLIC_BASE_URL: 'https://app.example.com/app' }, 'PUBLIC_BASE_URL', '/app'],
    ['P4 query', { PUBLIC_BASE_URL: 'https://app.example.com/?x=1' }, 'PUBLIC_BASE_URL'],
    ['P4 fragment', { PUBLIC_BASE_URL: 'https://app.example.com/#x' }, 'PUBLIC_BASE_URL'],
    ['P4 credentials', { PUBLIC_BASE_URL: 'https://user:pw@app.example.com' }, 'PUBLIC_BASE_URL', 'pw'],
    ['P5', { ALLOWED_ORIGINS: undefined }, 'ALLOWED_ORIGINS'],
    ['P6 http entry', { ALLOWED_ORIGINS: 'https://app.example.com,http://evil.example' }, 'ALLOWED_ORIGINS', 'evil.example'],
    ['P6 bad extension', { ALLOWED_ORIGINS: 'https://app.example.com,chrome-extension://short' }, 'ALLOWED_ORIGINS', 'short'],
    ['P6 path entry', { ALLOWED_ORIGINS: 'https://app.example.com,https://x.example/p' }, 'ALLOWED_ORIGINS', 'x.example'],
    ['P7', { ALLOWED_ORIGINS: EXT }, 'ALLOWED_ORIGINS'],
    ['P8', { TRUST_PROXY: undefined }, 'TRUST_PROXY'],
    ['P9', { DAILY_COST_LIMIT_USD: undefined }, 'DAILY_COST_LIMIT_USD'],
    ['P10', { LOG_LEVEL: 'debug' }, 'LOG_LEVEL'],
    ['P11', { DATABASE_PATH: ':memory:' }, 'DATABASE_PATH'],
    ['P12', { REQUIRE_CONSENT: 'false' }, 'REQUIRE_CONSENT'],
    ['P14 ipv4 /0', { TRUST_PROXY: '0.0.0.0/0' }, 'TRUST_PROXY'],
    ['P14 ipv6 /0', { TRUST_PROXY: 'loopback, ::/0' }, 'TRUST_PROXY'],
    ['P13', { OAUTH_REDIRECT_BASE_URL: 'http://oauth.example.com' }, 'OAUTH_REDIRECT_BASE_URL', 'oauth.example.com'],
  ];

  for (const [name, overrides, variable, secret] of cases) {
    it(`${name} alone fails naming ${variable} and never the value`, () => {
      const p = problemsOf(overrides);
      expect(p.length).toBe(1);
      expect(p[0]).toContain(variable);
      if (secret) expect(p.join('\n')).not.toContain(secret);
    });
  }

  it('never echoes API key values', () => {
    const p = problemsOf({ MOCK_MODE: 'true' });
    expect(p.join('')).not.toContain('dummy-key');
  });

  const warn: Array<[string, Record<string, string | undefined>, string]> = [
    ['W1', { STORAGE_BACKEND: 'files' }, 'STORAGE_BACKEND'],
    ['W2 empty', { SESSION_RETENTION_DAYS: undefined }, 'SESSION_RETENTION_DAYS'],
    ['W2 zero', { SESSION_RETENTION_DAYS: '0' }, 'SESSION_RETENTION_DAYS'],
    ['W3', { ALLOWED_ORIGINS: `https://app.example.com,${DEV_EXTENSION_ORIGIN}` }, 'extension origin'],
    ['W4', { PDF_CHROMIUM_SANDBOX: 'false' }, 'PDF_CHROMIUM_SANDBOX'],
    ['W5', { METRICS_TOKEN: undefined }, 'METRICS_TOKEN'],
    ['W7', { HOST: '0.0.0.0' }, 'HOST'],
    ['W6', { SMTP_URL: 'smtp://user:secretpw@mail.example.com:25', EMAIL_FROM: 'a@example.com' }, 'SMTP_URL'],
  ];
  for (const [name, overrides, text] of warn) {
    it(`${name} is a warning, not a problem`, () => {
      const env: Record<string, string | undefined> = { ...SAFE, ...overrides };
      for (const k of Object.keys(env)) if (env[k] === undefined) delete env[k];
      const r = check(env as Env);
      expect(r.problems).toEqual([]);
      expect(r.warnings.length).toBe(1);
      expect(r.warnings[0]).toContain(text);
      expect(r.warnings[0]).not.toContain('secretpw');
    });
  }

  it('does not warn about HOST on loopback hosts, and /8 or /32 trust is fine', () => {
    for (const host of ['127.0.0.1', 'localhost', '::1']) expect(check({ ...SAFE, HOST: host }).warnings).toEqual([]);
    expect(check({ ...SAFE, TRUST_PROXY: '10.0.0.0/8, 192.168.1.5/32' }).problems).toEqual([]);
  });

  it('compares origins with default ports normalised (https://x:443 == https://x)', () => {
    const r = check({ ...SAFE, PUBLIC_BASE_URL: 'https://app.example.com:443', ALLOWED_ORIGINS: `https://app.example.com,${EXT}` });
    expect(r.problems).toEqual([]);
    const r2 = check({ ...SAFE, ALLOWED_ORIGINS: `https://APP.example.com:443,${EXT}` });
    expect(r2.problems).toEqual([]);
    expect(check({ ...SAFE, ALLOWED_ORIGINS: `https://app.example.com:8443,${EXT}` }).problems.join()).toContain('ALLOWED_ORIGINS');
  });

  it('does not warn for smtps or port 587', () => {
    expect(check({ ...SAFE, SMTP_URL: 'smtp://u:p@mail.example.com:587', EMAIL_FROM: 'a@example.com' }).warnings).toEqual([]);
    expect(check({ ...SAFE, SMTP_URL: 'smtps://u:p@mail.example.com', EMAIL_FROM: 'a@example.com' }).warnings).toEqual([]);
  });
});

describe('parseConfig in production', () => {
  it('throws ConfigError listing all problems at once', () => {
    let err: unknown;
    try {
      cfg({ NODE_ENV: 'production', MOCK_MODE: 'true', LOG_LEVEL: 'debug' });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ConfigError);
    const problems = (err as ConfigError).problems.join('\n');
    for (const v of ['MOCK_MODE', 'AUTH_REQUIRED', 'SONIOX_API_KEY', 'ANTHROPIC_API_KEY', 'PUBLIC_BASE_URL', 'ALLOWED_ORIGINS', 'TRUST_PROXY', 'DAILY_COST_LIMIT_USD', 'LOG_LEVEL']) {
      expect(problems).toContain(v);
    }
  });

  it('accepts the same unsafe flags outside production', () => {
    const c = cfg({ MOCK_MODE: 'true', LOG_LEVEL: 'debug', DATABASE_PATH: ':memory:', REQUIRE_CONSENT: 'false' });
    expect(c.production).toBe(false);
    expect(cfg({ NODE_ENV: 'staging', MOCK_MODE: 'true' }).mockMode).toBe(true);
  });

  it('defaults REQUIRE_CONSENT to true on a loopback HOST', () => {
    const c = cfg({ ...SAFE, HOST: '127.0.0.1' });
    expect(c.requireConsent).toBe(true);
  });
});
