import { afterEach, describe, expect, it } from 'vitest';
import { createLogger } from '../src/log';
import { bootUsage, audio, speak, startSession, type UsageApp } from './helpers/usage-app';

let h: UsageApp;
afterEach(async () => {
  await h?.app.close();
});

const DAY = 86_400_000;

describe('daily cost guard (DAILY_COST_LIMIT_USD)', () => {
  it('admits below the limit and refuses after enough usage, while the running session keeps translating', async () => {
    // test prices: 1 micro-USD per audio ms, so 60 s of audio = $0.06
    h = await bootUsage({ env: { DAILY_COST_LIMIT_USD: '0.10' }, real: true });
    const a = await startSession(h, h.accounts.ana!);
    a.session.writeAudio(audio(60_000));
    const b = await startSession(h, h.accounts.bob!); // $0.06 < $0.10
    a.session.writeAudio(audio(60_000)); // $0.12
    await expect(startSession(h, h.accounts.bob!)).rejects.toMatchObject({
      code: 'CAPACITY_REACHED',
      message: "Minuvo has reached today's capacity. New meetings can start after 00:00 UTC.",
      retryable: true,
      retryAfterMs: 2 * 3_600_000,
    });
    expect(h.app.context.metrics.snapshot().sessions.refusedTotal).toEqual({ CAPACITY_REACHED: 1 });
    expect(h.app.context.metrics.snapshot().cost).toMatchObject({ limitUsd: 0.1, limitReached: true });
    // running sessions continue: audio, translation, final notes
    await speak(h, a.sink, 'Merhaba dunya', 1000, 0);
    await speak(h, b.sink, 'Baska bir cumle', 1000, 1);
    expect(a.sink.ofType('translation.final')).toHaveLength(1);
    expect(b.sink.ofType('translation.final')).toHaveLength(1);
    await a.session.end('user');
    await a.session.settled();
    expect(a.sink.ofType('notes.ready').length).toBeGreaterThan(0);
  });

  it('resume and notes requests are not blocked', async () => {
    h = await bootUsage({ env: { DAILY_COST_LIMIT_USD: '0.01' }, real: true });
    const a = await startSession(h, h.accounts.ana!);
    a.session.writeAudio(audio(60_000));
    await expect(startSession(h, h.accounts.bob!)).rejects.toMatchObject({ code: 'CAPACITY_REACHED' });
    a.session.detach(a.sink);
    const { CapturingSink } = await import('./helpers/fakes');
    expect(h.app.context.sessions.resume(a.session.id, a.session.resumeToken, new CapturingSink())).toBe(a.session);
    await a.session.end('user');
    await a.session.settled();
    expect(await h.app.context.sessions.regenerateNotes(a.session.id)).toBe('started');
  });

  it('logs exactly one error line for many refusals (and one 80% warning)', async () => {
    const lines: string[] = [];
    h = await bootUsage({ env: { DAILY_COST_LIMIT_USD: '0.10' }, real: true, logger: createLogger({ level: 'info', sink: (l) => lines.push(l) }) });
    const a = await startSession(h, h.accounts.ana!);
    a.session.writeAudio(audio(85_000)); // $0.085 = 85 %
    await startSession(h, h.accounts.bob!); // admitted, evaluates the 80 % alert
    a.session.writeAudio(audio(30_000));
    for (let i = 0; i < 6; i++) await expect(startSession(h, h.accounts.bob!)).rejects.toMatchObject({ code: 'CAPACITY_REACHED' });
    h.app.context.usage.flush();
    const parsed = lines.map((l) => JSON.parse(l) as { level: string; msg: string });
    expect(parsed.filter((l) => l.level === 'error' && l.msg === 'daily cost limit reached')).toHaveLength(1);
    expect(parsed.filter((l) => l.msg === 'daily cost at 80%')).toHaveLength(1);
    expect(lines.join('\n')).not.toContain('bob@example.com');
  });

  it('the next UTC day admits again', async () => {
    h = await bootUsage({ env: { DAILY_COST_LIMIT_USD: '0.05' }, real: true });
    const a = await startSession(h, h.accounts.ana!);
    a.session.writeAudio(audio(60_000));
    await expect(startSession(h, h.accounts.bob!)).rejects.toMatchObject({ code: 'CAPACITY_REACHED' });
    h.clock.v += DAY;
    await startSession(h, h.accounts.bob!);
    expect(h.app.context.metrics.snapshot().cost.day).toBe('2026-12-05');
  });

  it('never refuses without a limit', async () => {
    h = await bootUsage({ real: true, env: { USER_SESSION_LIMIT: '100' } });
    const a = await startSession(h, h.accounts.ana!);
    a.session.writeAudio(audio(3_600_000));
    await startSession(h, h.accounts.ana!);
    expect(h.app.context.metrics.snapshot().cost.limitUsd).toBeNull();
  });

  it('counts translations, notes and notes translations of every user', async () => {
    h = await bootUsage({ env: { DAILY_COST_LIMIT_USD: '0.30' }, real: true });
    h.translator.reportUsage = { inputTokens: 100, outputTokens: 50 }; // 100*1000 + 50*2000 = 200000 micro = $0.20
    const a = await startSession(h, h.accounts.ana!);
    await speak(h, a.sink);
    await startSession(h, h.accounts.bob!); // $0.20 < $0.30
    await a.session.end('user');
    await a.session.settled(); // final notes: 100 in, 10 out = 100000 + 20000 -> $0.32 in total
    await expect(startSession(h, h.accounts.bob!)).rejects.toMatchObject({ code: 'CAPACITY_REACHED' });
  });
});
