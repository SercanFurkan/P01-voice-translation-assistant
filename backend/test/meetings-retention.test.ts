import { afterEach, describe, expect, it } from 'vitest';
import { createSpeechServices } from '@p01/speech';
import { startApp, type RunningApp } from '../src/app';
import { createLogger, silentLogger } from '../src/log';
import { RETENTION_FIRST_RUN_MS, RETENTION_INTERVAL_MS, RetentionJob, type RetentionClock } from '../src/meetings/retention';
import type { DeletionReason } from '../src/meetings/deletion';
import { FakeMeetingRepository } from './helpers/fake-meeting-repository';
import { CapturingSink } from './helpers/fakes';
import { makeTmpDir } from './helpers/tmp';

const DAY = 86_400_000;

/** Manual clock: timers fire only when the test advances time. */
class FakeClock implements RetentionClock {
  t = Date.UTC(2026, 5, 1);
  private seq = 0;
  readonly timers = new Map<number, { at: number; fn: () => void }>();
  created = 0;
  now = () => this.t;
  setTimeout = (fn: () => void, ms: number) => {
    const id = ++this.seq;
    this.created++;
    this.timers.set(id, { at: this.t + ms, fn });
    return id;
  };
  clearTimeout = (h: unknown) => void this.timers.delete(h as number);
  /** Advances time and runs the timers that fall due (one level; re-armed timers wait for the next advance). */
  advance(ms: number): void {
    this.t += ms;
    for (const [id, tm] of [...this.timers]) {
      if (tm.at <= this.t) {
        this.timers.delete(id);
        tm.fn();
      }
    }
  }
}

const sid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const flush = () => new Promise((r) => setTimeout(r, 5));

function setup(days = 30, live: string[] = []) {
  const clock = new FakeClock();
  const repo = new FakeMeetingRepository();
  const deleted: Array<[string, DeletionReason]> = [];
  const gates: Array<() => void> = [];
  let hold = false;
  const job = new RetentionJob({
    days,
    repository: repo,
    deletion: {
      deleteSession: async (id, reason) => {
        if (hold) await new Promise<void>((r) => gates.push(r));
        repo.deleteSession(id);
        deleted.push([id, reason]);
        return 'deleted';
      },
    },
    sessions: { get: (id) => (live.includes(id) ? { hasEnded: false } : undefined) },
    log: silentLogger,
    clock,
  });
  return { clock, repo, job, deleted, gates, hold: (v: boolean) => (hold = v) };
}

describe('RetentionJob.runOnce (fake clock)', () => {
  it('deletes only meetings that ended before the cutoff (exclusive), any owner, and reports counts', async () => {
    const s = setup(30);
    const cutoff = s.clock.t - 30 * DAY;
    s.repo.add({ sessionId: sid(1), ownerId: 'u1', startedAtMs: cutoff - DAY, endedAtMs: cutoff - 1 });
    s.repo.add({ sessionId: sid(2), ownerId: null, startedAtMs: cutoff - 5 * DAY, endedAtMs: cutoff - 4 * DAY });
    s.repo.add({ sessionId: sid(3), startedAtMs: cutoff - DAY, endedAtMs: cutoff }); // exactly at the cutoff: kept
    s.repo.add({ sessionId: sid(4), startedAtMs: cutoff - 10 * DAY, endedAtMs: cutoff + DAY }); // started long ago, ended recently: kept
    s.repo.add({ sessionId: sid(5), startedAtMs: cutoff - DAY, endedAtMs: null, state: 'active' }); // never ended: age = start
    const result = await s.job.runOnce();
    expect(result).toEqual({ deleted: 3, skippedLive: 0, failed: 0 });
    expect(s.deleted.map(([id]) => id).sort()).toEqual([sid(1), sid(2), sid(5)]);
    expect(s.deleted.every(([, r]) => r === 'retention')).toBe(true);
    expect(s.repo.has(sid(3))).toBe(true);
    expect(s.repo.has(sid(4))).toBe(true);
  });

  it('one ms later the meeting at the boundary goes', async () => {
    const s = setup(1);
    const ended = s.clock.t - DAY;
    s.repo.add({ sessionId: sid(1), startedAtMs: ended - 1000, endedAtMs: ended });
    expect((await s.job.runOnce()).deleted).toBe(0);
    s.clock.t += 1;
    expect((await s.job.runOnce()).deleted).toBe(1);
  });

  it('skips meetings that are live in memory (and does not loop on them)', async () => {
    const s = setup(1, [sid(1)]);
    const old = s.clock.t - 10 * DAY;
    s.repo.add({ sessionId: sid(1), startedAtMs: old, endedAtMs: null, state: 'active' });
    s.repo.add({ sessionId: sid(2), startedAtMs: old, endedAtMs: old + 1 });
    expect(await s.job.runOnce()).toEqual({ deleted: 1, skippedLive: 1, failed: 0 });
    expect(s.repo.has(sid(1))).toBe(true);
  });

  it('processes more than one batch', async () => {
    const s = setup(1);
    const old = s.clock.t - 10 * DAY;
    for (let i = 1; i <= 250; i++) s.repo.add({ sessionId: sid(i), startedAtMs: old + i, endedAtMs: old + i });
    expect((await s.job.runOnce()).deleted).toBe(250);
  });

  it('permanently failing meetings do not starve the ones behind them (keyset paging)', async () => {
    const clock = new FakeClock();
    const repo = new FakeMeetingRepository();
    const old = clock.t - 10 * DAY;
    for (let i = 1; i <= 120; i++) repo.add({ sessionId: sid(i), startedAtMs: old + i, endedAtMs: old + i }); // 120 undeletable
    repo.add({ sessionId: sid(500), startedAtMs: old + 1000, endedAtMs: old + 1000 }); // deletable, newest of the expired
    const tried: string[] = [];
    const job = new RetentionJob({
      days: 1,
      repository: repo,
      deletion: {
        deleteSession: async (id) => {
          tried.push(id);
          if (id !== sid(500)) throw Object.assign(new Error('EACCES'), { name: 'EACCES' });
          repo.deleteSession(id);
          return 'deleted';
        },
      },
      sessions: { get: () => undefined },
      log: silentLogger,
      clock,
    });
    expect(await job.runOnce()).toEqual({ deleted: 1, skippedLive: 0, failed: 120 });
    expect(repo.has(sid(500))).toBe(false);
    expect(tried).toHaveLength(121); // each tried exactly once per run
  });

  it('is single-flight', async () => {
    const s = setup(1);
    const old = s.clock.t - 10 * DAY;
    s.repo.add({ sessionId: sid(1), startedAtMs: old, endedAtMs: old });
    s.hold(true);
    const a = s.job.runOnce();
    const b = s.job.runOnce();
    expect(b).toBe(a);
    await flush();
    s.gates.splice(0).forEach((g) => g());
    await a;
    expect(s.deleted).toHaveLength(1);
  });

  it('a failing deletion is counted, the rest goes on', async () => {
    const clock = new FakeClock();
    const repo = new FakeMeetingRepository();
    const old = clock.t - 10 * DAY;
    repo.add({ sessionId: sid(1), startedAtMs: old, endedAtMs: old }).add({ sessionId: sid(2), startedAtMs: old, endedAtMs: old + 1 });
    const job = new RetentionJob({
      days: 1,
      repository: repo,
      deletion: { deleteSession: async (id) => { if (id === sid(1)) throw new Error('disk'); repo.deleteSession(id); return 'deleted'; } },
      sessions: { get: () => undefined },
      log: silentLogger,
      clock,
    });
    expect(await job.runOnce()).toEqual({ deleted: 1, skippedLive: 0, failed: 1 });
  });

  it('logs counts and the cutoff only', async () => {
    const lines: string[] = [];
    const clock = new FakeClock();
    const repo = new FakeMeetingRepository().add({ sessionId: sid(1), startedAtMs: 0, endedAtMs: 1, userTitle: 'Gizli' });
    const job = new RetentionJob({
      days: 1, repository: repo, deletion: { deleteSession: async (id) => { repo.deleteSession(id); return 'deleted'; } },
      sessions: { get: () => undefined }, log: createLogger({ sink: (l) => lines.push(l) }), clock,
    });
    await job.runOnce();
    const entry = JSON.parse(lines.at(-1)!) as Record<string, unknown>;
    expect(entry).toMatchObject({ msg: 'retention run', deleted: 1, skippedLive: 0, cutoff: new Date(clock.t - DAY).toISOString() });
    expect(entry.durationMs).toBeTypeOf('number');
    expect(lines.join('')).not.toContain('Gizli');
  });
});

describe('RetentionJob schedule', () => {
  it('first run after 60 s, then every 24 h; close() stops it', async () => {
    const s = setup(1);
    s.job.start();
    s.job.start(); // idempotent
    expect(s.clock.created).toBe(1);
    const old = s.clock.t - 10 * DAY;
    s.repo.add({ sessionId: sid(1), startedAtMs: old, endedAtMs: old });
    s.clock.advance(RETENTION_FIRST_RUN_MS - 1);
    await flush();
    expect(s.deleted).toHaveLength(0);
    s.clock.advance(1);
    await flush();
    expect(s.deleted).toHaveLength(1);
    expect(s.clock.timers.size).toBe(1); // re-armed
    const [next] = [...s.clock.timers.values()];
    expect(next!.at - s.clock.t).toBe(RETENTION_INTERVAL_MS);

    s.repo.add({ sessionId: sid(2), startedAtMs: old, endedAtMs: old });
    s.clock.advance(RETENTION_INTERVAL_MS);
    await flush();
    expect(s.deleted).toHaveLength(2);

    await s.job.close();
    expect(s.clock.timers.size).toBe(0);
    s.job.start();
    expect(s.clock.timers.size).toBe(0); // closed jobs do not restart
  });

  it('close() waits for a running pass', async () => {
    const s = setup(1);
    const old = s.clock.t - 10 * DAY;
    s.repo.add({ sessionId: sid(1), startedAtMs: old, endedAtMs: old });
    s.hold(true);
    const run = s.job.runOnce();
    let closed = false;
    const closing = s.job.close().then(() => (closed = true));
    await flush();
    expect(closed).toBe(false);
    s.gates.splice(0).forEach((g) => g());
    await run;
    await closing;
    expect(closed).toBe(true);
  });
});

describe('retention in the app', () => {
  const apps: RunningApp[] = [];
  afterEach(async () => {
    for (const a of apps.splice(0)) await a.close();
  });

  async function boot(env: Record<string, string>, clock: FakeClock, lines: string[] = []) {
    const full = { MOCK_MODE: 'true', ...env };
    const app = await startApp({
      env: { PORT: '0', HOST: '127.0.0.1', DATA_DIR: makeTmpDir('p01-data-'), ...full },
      services: createSpeechServices(full),
      logger: createLogger({ level: 'debug', sink: (l) => lines.push(l) }),
      meetingsClock: clock,
    });
    apps.push(app);
    return app;
  }

  async function endedMeeting(app: RunningApp) {
    const session = await app.context.sessions.start({ sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['mic'], notesLanguages: ['tr'] }, new CapturingSink());
    await session.end('user');
    await session.settled();
    return session.id;
  }

  it('off by default: no timer is created', async () => {
    const clock = new FakeClock();
    const app = await boot({}, clock);
    await endedMeeting(app);
    expect(clock.created).toBe(0);
  });

  it('removes expired meetings (rows, search docs) after the first run and keeps recent ones', async () => {
    const clock = new FakeClock();
    clock.t = Date.now();
    const app = await boot({ SESSION_RETENTION_DAYS: '7' }, clock);
    const id = await endedMeeting(app);
    app.context.meetings!.setTitle(id, 'Zebra toplantısı');
    const search = () => app.context.meetings!.search({ scope: { userId: null, includeOwnerless: true }, tokens: ['zebra'], limit: 5, after: null }).rows.length;
    expect(search()).toBe(1);
    expect(clock.created).toBe(1);

    clock.advance(RETENTION_FIRST_RUN_MS);
    await flush();
    expect(app.context.meetings!.getMeta(id)).not.toBeNull(); // 7 days not over yet

    clock.t += 8 * DAY;
    clock.advance(RETENTION_INTERVAL_MS);
    await new Promise((r) => setTimeout(r, 50));
    expect(app.context.meetings!.getMeta(id)).toBeNull();
    expect(search()).toBe(0);
    expect(await app.context.store.load(id)).toBeNull();
  });

  it('files mode: ignored with one warning and no timer', async () => {
    const clock = new FakeClock();
    const lines: string[] = [];
    await boot({ SESSION_RETENTION_DAYS: '7', STORAGE_BACKEND: 'files' }, clock, lines);
    expect(clock.created).toBe(0);
    const warn = lines.map((l) => JSON.parse(l) as { level: string; msg: string }).filter((e) => e.msg === 'SESSION_RETENTION_DAYS ignored: it needs STORAGE_BACKEND=db');
    expect(warn).toHaveLength(1);
    expect(warn[0]!.level).toBe('warn');
  });

  it('close() cancels the pending timer', async () => {
    const clock = new FakeClock();
    const app = await boot({ SESSION_RETENTION_DAYS: '7' }, clock);
    expect(clock.timers.size).toBe(1);
    await app.close();
    expect(clock.timers.size).toBe(0);
  });
});
