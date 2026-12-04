import type { Logger } from '../log';
import type { MeetingDeletion } from './deletion';
import type { MeetingRepository } from './repository';

const DAY_MS = 86_400_000;
export const RETENTION_FIRST_RUN_MS = 60_000;
export const RETENTION_INTERVAL_MS = DAY_MS;
const BATCH = 100;

/** Injected clock; the test hook `CreateAppOptions.meetingsClock` (never from env). */
export interface RetentionClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const systemClock: RetentionClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => {
    const t = setTimeout(fn, ms);
    t.unref();
    return t;
  },
  clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
};

export interface RetentionResult {
  deleted: number;
  skippedLive: number;
  failed: number;
}

export interface RetentionJobDeps {
  /** SESSION_RETENTION_DAYS (1..3650). */
  days: number;
  repository: MeetingRepository;
  deletion: Pick<MeetingDeletion, 'deleteSession'>;
  sessions: { get(id: string): { hasEnded: boolean } | undefined };
  log: Logger;
  clock?: RetentionClock;
}

/** Deletes meetings N days after they ended (ARCHITECTURE §20.13). Logs counts and timing only. */
export class RetentionJob {
  private readonly clock: RetentionClock;
  private timer: unknown = null;
  private running: Promise<RetentionResult> | null = null;
  private closed = false;

  constructor(private readonly deps: RetentionJobDeps) {
    this.clock = deps.clock ?? systemClock;
  }

  /** First run 60 s from now, then every 24 h. */
  start(): void {
    if (this.closed || this.timer !== null) return;
    this.schedule(RETENTION_FIRST_RUN_MS);
  }

  private schedule(ms: number): void {
    this.timer = this.clock.setTimeout(() => {
      this.timer = null;
      void this.runOnce().finally(() => {
        if (!this.closed) this.schedule(RETENTION_INTERVAL_MS);
      });
    }, ms);
  }

  /** One pass. Single-flight: an overlapping call returns the running pass. */
  runOnce(): Promise<RetentionResult> {
    this.running ??= this.pass().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async pass(): Promise<RetentionResult> {
    const d = this.deps;
    const started = this.clock.now();
    const cutoff = started - d.days * DAY_MS;
    const seen = new Set<string>();
    const result: RetentionResult = { deleted: 0, skippedLive: 0, failed: 0 };
    try {
      for (;;) {
        const fresh = d.repository.expiredSessionIds(cutoff, BATCH).filter((id) => !seen.has(id));
        if (fresh.length === 0) break;
        for (const id of fresh) {
          seen.add(id);
          const live = d.sessions.get(id);
          if (live && !live.hasEnded) {
            result.skippedLive++;
            continue;
          }
          try {
            if ((await d.deletion.deleteSession(id, 'retention')) === 'live') result.skippedLive++;
            else result.deleted++;
          } catch {
            result.failed++; // the deletion logged the cause; the meeting is retried on the next run
          }
        }
      }
    } catch (err) {
      d.log.error('retention run failed', { errName: err instanceof Error ? err.name : 'unknown' });
    }
    d.log.info('retention run', {
      cutoff: new Date(cutoff).toISOString(),
      deleted: result.deleted,
      skippedLive: result.skippedLive,
      ...(result.failed > 0 ? { failed: result.failed } : {}),
      durationMs: this.clock.now() - started,
    });
    return result;
  }

  /** Stops the timer and waits for a running pass. */
  async close(): Promise<void> {
    this.closed = true;
    if (this.timer !== null) this.clock.clearTimeout(this.timer);
    this.timer = null;
    await this.running?.catch(() => undefined);
  }
}
