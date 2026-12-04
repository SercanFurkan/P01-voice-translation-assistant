import { afterEach, describe, expect, it } from 'vitest';
import { bootUsage, audio, speak, startSession, type UsageApp } from './helpers/usage-app';

let h: UsageApp;
afterEach(async () => {
  await h?.app.close();
});

const DAY = 86_400_000;
const refusals = (): Record<string, number> => h.app.context.metrics.snapshot().sessions.refusedTotal as Record<string, number>;

describe('server session limit (SESSION_LIMIT)', () => {
  it('refuses the start over the limit with the busy message and counts it', async () => {
    h = await bootUsage({ env: { SESSION_LIMIT: '2' }, accounts: false });
    await startSession(h, null);
    await startSession(h, null);
    await expect(startSession(h, null)).rejects.toMatchObject({
      code: 'SESSION_LIMIT_REACHED', message: 'The server is busy. Try again in a few minutes.', retryable: true,
    });
    expect(refusals()).toEqual({ SESSION_LIMIT_REACHED: 1 });
  });

  it('an ended session frees its slot', async () => {
    h = await bootUsage({ env: { SESSION_LIMIT: '1' }, accounts: false });
    const a = await startSession(h, null);
    await expect(startSession(h, null)).rejects.toMatchObject({ code: 'SESSION_LIMIT_REACHED' });
    await a.session.end('user');
    await startSession(h, null);
  });

  it('defaults to 5', async () => {
    h = await bootUsage({ accounts: false });
    for (let i = 0; i < 5; i++) await startSession(h, null);
    await expect(startSession(h, null)).rejects.toMatchObject({ code: 'SESSION_LIMIT_REACHED' });
  });
});

describe('per-user session limit (USER_SESSION_LIMIT)', () => {
  it('refuses a user over the limit, not retryable, naming the count; other users are unaffected', async () => {
    h = await bootUsage({ env: { USER_SESSION_LIMIT: '1' } });
    await startSession(h, h.accounts.ana!);
    await expect(startSession(h, h.accounts.ana!)).rejects.toMatchObject({
      code: 'SESSION_LIMIT_REACHED', message: 'You already have 1 meetings running. End one first.', retryable: false,
    });
    await startSession(h, h.accounts.bob!);
    expect(refusals()).toEqual({ SESSION_LIMIT_REACHED: 1 });
  });

  it('does not count anonymous sessions per user (only the server limit)', async () => {
    h = await bootUsage({ env: { USER_SESSION_LIMIT: '1' }, accounts: false });
    for (let i = 0; i < 3; i++) await startSession(h, null);
  });

  it('defaults to 2', async () => {
    h = await bootUsage();
    await startSession(h, h.accounts.ana!);
    await startSession(h, h.accounts.ana!);
    await expect(startSession(h, h.accounts.ana!)).rejects.toMatchObject({ code: 'SESSION_LIMIT_REACHED', retryable: false });
  });

  it('the server limit is checked before the user limit', async () => {
    h = await bootUsage({ env: { SESSION_LIMIT: '1', USER_SESSION_LIMIT: '1' } });
    await startSession(h, h.accounts.ana!);
    await expect(startSession(h, h.accounts.ana!)).rejects.toMatchObject({ message: 'The server is busy. Try again in a few minutes.', retryable: true });
  });
});

describe('daily meeting minutes (USER_DAILY_MINUTES)', () => {
  it('refuses a new start once the minutes are used, with retryAfterMs to UTC midnight; a running session continues', async () => {
    h = await bootUsage({ env: { USER_DAILY_MINUTES: '1' } });
    const a = await startSession(h, h.accounts.ana!);
    a.session.writeAudio(audio(60_000)); // exactly one minute
    await expect(startSession(h, h.accounts.ana!)).rejects.toMatchObject({
      code: 'USAGE_LIMIT_REACHED', message: 'Daily meeting time used up. It resets at 00:00 UTC.', retryable: true, retryAfterMs: 2 * 3_600_000,
    });
    expect(refusals()).toEqual({ USAGE_LIMIT_REACHED: 1 });
    // the admitted session keeps working
    await speak(h, a.sink);
    expect(a.sink.ofType('translation.final')).toHaveLength(1);
    // other users are not affected
    await startSession(h, h.accounts.bob!);
  });

  it('resume is never refused by the limits', async () => {
    h = await bootUsage({ env: { USER_DAILY_MINUTES: '1', SESSION_LIMIT: '1' } });
    const a = await startSession(h, h.accounts.ana!);
    a.session.writeAudio(audio(61_000));
    a.session.detach(a.sink);
    const sink2 = new (await import('./helpers/fakes')).CapturingSink();
    const resumed = h.app.context.sessions.resume(a.session.id, a.session.resumeToken, sink2);
    expect(resumed).toBe(a.session);
  });

  it('counts minutes from the database after a day change: the next UTC day admits again', async () => {
    h = await bootUsage({ env: { USER_DAILY_MINUTES: '1' } });
    const a = await startSession(h, h.accounts.ana!);
    a.session.writeAudio(audio(60_000));
    await expect(startSession(h, h.accounts.ana!)).rejects.toMatchObject({ code: 'USAGE_LIMIT_REACHED' });
    h.clock.v += DAY;
    await startSession(h, h.accounts.ana!);
  });

  it('USER_DAILY_MINUTES=0 turns the limit off', async () => {
    h = await bootUsage({ env: { USER_DAILY_MINUTES: '0', USER_SESSION_LIMIT: '100' } });
    const a = await startSession(h, h.accounts.ana!);
    a.session.writeAudio(audio(10 * 3_600_000));
    await startSession(h, h.accounts.ana!);
  });

  it('is not charged to anonymous sessions', async () => {
    h = await bootUsage({ env: { USER_DAILY_MINUTES: '1' }, accounts: false });
    const a = await startSession(h, null);
    a.session.writeAudio(audio(120_000));
    await startSession(h, null);
  });

  it('the cost guard is checked before the minutes', async () => {
    h = await bootUsage({ env: { USER_DAILY_MINUTES: '1', DAILY_COST_LIMIT_USD: '0.05' }, real: true });
    const a = await startSession(h, h.accounts.ana!);
    a.session.writeAudio(audio(60_000)); // 1 minute and $0.06
    await expect(startSession(h, h.accounts.ana!)).rejects.toMatchObject({ code: 'CAPACITY_REACHED' });
  });
});
