import { describe, expect, it } from 'vitest';
import { collectSecrets, createLogger, REDACTED } from '../src/log';

const KEY = 'sk-ant-api03-SUPERSECRETVALUE1234567890';
const SONIOX = 'soniox_live_abcdef1234567890';

function capture(level: 'debug' | 'info' | 'warn' | 'error' = 'debug') {
  const lines: string[] = [];
  const log = createLogger(
    { level, sink: (l) => lines.push(l), secrets: collectSecrets({ ANTHROPIC_API_KEY: KEY, SONIOX_API_KEY: SONIOX, PORT: '8787' }) },
    { component: 'test' },
  );
  return { lines, log };
}

describe('logger redaction', () => {
  it('collects only secret-looking env values', () => {
    const s = collectSecrets({ ANTHROPIC_API_KEY: KEY, PORT: '8787', SONIOX_API_KEY: '', X_TOKEN: 'abc' });
    expect(s).toEqual([KEY]);
  });

  it('scrubs secret values from messages and string fields', () => {
    const { lines, log } = capture();
    log.info(`connecting with ${KEY}`, { detail: `header Authorization failed for ${SONIOX}` });
    const out = lines.join('\n');
    expect(out).not.toContain(KEY);
    expect(out).not.toContain(SONIOX);
    expect(out).toContain(REDACTED);
  });

  it('keeps nested numeric usage counters visible but redacts string token values', () => {
    const { lines, log } = capture();
    log.info('session ended', { notesUsage: { inputTokens: 120, outputTokens: 30 }, inputTokens: '120', resumeToken: 5 });
    const entry = JSON.parse(lines[0]!);
    expect(entry.notesUsage).toEqual({ inputTokens: 120, outputTokens: 30 });
    expect(entry.inputTokens).toBe(REDACTED);
    expect(entry.resumeToken).toBe(REDACTED);
  });

  it('hides secret-looking field names (nested, arrays)', () => {
    const { lines, log } = capture();
    log.info('x', {
      apiKey: 'plain',
      nested: { resumeToken: 'abc', ok: 1, list: [{ authorization: 'Bearer abcdefghijkl' }] },
    });
    const entry = JSON.parse(lines[0]!);
    expect(entry.apiKey).toBe(REDACTED);
    expect(entry.nested.resumeToken).toBe(REDACTED);
    expect(entry.nested.ok).toBe(1);
    expect(entry.nested.list[0].authorization).toBe(REDACTED);
  });

  it('redacts bearer tokens inside text and secrets inside Error messages', () => {
    const { lines, log } = capture();
    log.error('failed', { err: new Error(`bad key ${KEY}`), header: 'Authorization: Bearer abcdefghijklmnop' });
    const out = lines.join('\n');
    expect(out).not.toContain(KEY);
    expect(out).not.toContain('abcdefghijklmnop');
  });

  it('respects the level and merges child bindings', () => {
    const { lines, log } = capture('warn');
    log.info('hidden');
    log.child({ sessionId: 's1' }).warn('shown');
    expect(lines).toHaveLength(1);
    const entry = JSON.parse(lines[0]!);
    expect(entry).toMatchObject({ level: 'warn', msg: 'shown', component: 'test', sessionId: 's1' });
  });

  it('survives circular structures', () => {
    const { lines, log } = capture();
    const a: Record<string, unknown> = { name: 'a' };
    a.self = a;
    log.info('cyc', { a });
    expect(JSON.parse(lines[0]!).a.self).toBe('[Circular]');
  });
});

describe('token usage counters', () => {
  it('numeric inputTokens/outputTokens are logged, but a string under those keys is still redacted', () => {
    const lines: string[] = [];
    const log = createLogger({ level: 'info', sink: (l) => lines.push(l) });
    log.info('notes call', { inputTokens: 12, outputTokens: 34, resumeToken: 'abc', accessToken: 'xyz' });
    log.info('x', { inputTokens: 'sneaky' });
    const first = JSON.parse(lines[0]!);
    expect(first).toMatchObject({ inputTokens: 12, outputTokens: 34, resumeToken: '[REDACTED]', accessToken: '[REDACTED]' });
    expect(JSON.parse(lines[1]!).inputTokens).toBe('[REDACTED]');
  });

  it('numeric translationTokens is logged; a string under that key is redacted', () => {
    const lines: string[] = [];
    const log = createLogger({ level: 'info', sink: (l) => lines.push(l) });
    log.info('session ended', { translationTokens: 99 });
    log.info('x', { translationTokens: 'sneaky' });
    expect(JSON.parse(lines[0]!).translationTokens).toBe(99);
    expect(JSON.parse(lines[1]!).translationTokens).toBe('[REDACTED]');
  });
});

describe('sharing redaction (ARCHITECTURE §19.7)', () => {
  const lines: string[] = [];
  const mk = (secrets: string[] = []) => createLogger({ level: 'debug', sink: (l) => void lines.push(l), secrets });

  it('collectSecrets scrubs SMTP_URL, its decoded password and user', () => {
    const secrets = collectSecrets({ SMTP_URL: 'smtp://mailuser:p%40ss-word-1@smtp.example.com:587' });
    expect(secrets).toEqual(expect.arrayContaining(['smtp://mailuser:p%40ss-word-1@smtp.example.com:587', 'p%40ss-word-1', 'p@ss-word-1', 'mailuser']));
    lines.length = 0;
    mk(secrets).warn('failed for smtp://mailuser:p%40ss-word-1@smtp.example.com:587 with p@ss-word-1', { detail: 'user mailuser' });
    expect(lines.join('')).not.toMatch(/mailuser|p@ss-word-1|p%40ss/);
  });

  it('redacts recipient / email / to / webhookUrl / destinationUrl / signature keys, not values named otherwise', () => {
    lines.length = 0;
    mk().info('x', { recipients: ['a@b.co'], recipient: 'a@b.co', email: 'a@b.co', to: 'a@b.co', webhookUrl: 'https://h.example/x', destinationUrl: 'https://h.example/y', signature: 'sha256=ab', scope: 'email', total: 3 });
    const out = JSON.parse(lines[0]!) as Record<string, unknown>;
    for (const k of ['recipients', 'recipient', 'email', 'to', 'webhookUrl', 'destinationUrl', 'signature']) expect(out[k]).toBe('[REDACTED]');
    expect(out.scope).toBe('email');
    expect(out.total).toBe(3);
  });

  it('does not redact keys that merely contain "to"', () => {
    lines.length = 0;
    mk().info('x', { total: 1, tokenCount: undefined, store: 's', toolName: 't' });
    const out = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(out.total).toBe(1);
    expect(out.store).toBe('s');
    expect(out.toolName).toBe('t');
  });
});

describe('meeting text redaction (ARCHITECTURE §20.14)', () => {
  it.each(['q', 'query', 'snippet', 'title'])('redacts the key %s, also nested', (key) => {
    const { lines, log } = capture();
    log.info('search', { [key]: 'İstanbul toplantısı', nested: { [key]: 'gizli metin' }, sessionId: 'abc' });
    const out = lines.join('\n');
    expect(out).not.toContain('İstanbul');
    expect(out).not.toContain('gizli');
    expect(out).toContain(REDACTED);
    expect(out).toContain('abc');
  });
});

describe('client address redaction (ARCHITECTURE §21.4)', () => {
  it.each(['ip', 'ips', 'clientIp', 'remoteAddress', 'xForwardedFor', 'peer', 'remoteIp', 'remote_ip', 'x-real-ip', 'xRealIp', 'forwarded'])('redacts the key %s, also nested', (key) => {
    const { lines, log } = capture();
    log.warn('x', { [key]: '203.0.113.9', nested: { [key]: ['198.51.100.7'] }, scope: 'ip' });
    const out = lines.join('\n');
    expect(out).not.toContain('203.0.113.9');
    expect(out).not.toContain('198.51.100.7');
    expect(out).toContain(REDACTED);
    expect(out).toContain('"scope":"ip"');
  });

  it('does not redact unrelated keys that merely contain "ip"', () => {
    const { lines, log } = capture();
    log.info('x', { tips: 3, ship: 'yes' });
    expect(lines.join('\n')).toContain('"tips":3');
  });
});
