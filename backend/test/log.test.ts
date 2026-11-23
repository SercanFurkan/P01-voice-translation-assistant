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
});
