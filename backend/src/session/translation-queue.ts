/**
 * Per-session bounded-concurrency job queue for translations.
 *
 * Jobs start in FIFO order. A slow job never blocks the others (no head-of-line blocking beyond the concurrency limit),
 * so results can complete out of order.
 *
 * Two kinds of jobs with SEPARATE budgets (ARCHITECTURE §22.1): `primary` jobs run while fewer than `concurrency` primaries
 * are running, `extra` jobs run while fewer than max(1, concurrency - 1) extras are running, and only when no primary is
 * waiting. Extras therefore never take capacity from primaries: whatever the extras do (even a slow or retrying one),
 * the primary translation sees exactly the queue it would see without extras. The price is more simultaneous provider
 * calls: at most concurrency + max(1, concurrency - 1) (2 x concurrency - 1; 5 with the default 3).
 * Jobs receive an AbortSignal that fires on {@link abortAll}. A job's rejection is swallowed here:
 * jobs report their own outcome (the session sends translation.final / translation.failed).
 */
export type QueueJob = (signal: AbortSignal) => Promise<void>;
export type QueuePriority = 'primary' | 'extra';
/** `primary`: only primary jobs count; `all`: every job. */
export type IdleScope = 'all' | 'primary';

export class TranslationQueue {
  private readonly waiting: QueueJob[] = [];
  private readonly waitingExtra: QueueJob[] = [];
  private runningPrimary = 0;
  private runningExtra = 0;

  private controller = new AbortController();
  private idleResolvers: Array<{ scope: IdleScope; resolve: () => void }> = [];

  constructor(private readonly concurrency: number) {
    if (!Number.isInteger(concurrency) || concurrency < 1) throw new RangeError('concurrency must be a positive integer');
  }

  /** Queued + running jobs. */
  get pending(): number {
    return this.waiting.length + this.waitingExtra.length + this.runningPrimary + this.runningExtra;
  }

  get runningCount(): number {
    return this.runningPrimary + this.runningExtra;
  }

  enqueue(job: QueueJob, priority: QueuePriority = 'primary'): void {
    (priority === 'primary' ? this.waiting : this.waitingExtra).push(job);
    this.pump();
  }

  /** Jobs of the scope that are queued or running. */
  private pendingIn(scope: IdleScope): number {
    return scope === 'all' ? this.pending : this.waiting.length + this.runningPrimary;
  }

  /** Resolves when no job (of the scope) is queued or running. */
  idle(scope: IdleScope = 'all'): Promise<void> {
    if (this.pendingIn(scope) === 0) return Promise.resolve();
    return new Promise((resolve) => this.idleResolvers.push({ scope, resolve }));
  }

  /** Resolves true if the queue (of the scope) became idle within `timeoutMs`, false on timeout. */
  async drain(timeoutMs: number, scope: IdleScope = 'all'): Promise<boolean> {
    if (this.pendingIn(scope) === 0) return true;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), timeoutMs);
    });
    try {
      return await Promise.race([this.idle(scope).then(() => true as const), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Drop queued jobs and signal running ones to stop. New jobs may be enqueued afterwards. */
  abortAll(): void {
    this.waiting.length = 0;
    this.waitingExtra.length = 0;
    this.controller.abort();
    this.controller = new AbortController();
    this.notifyIdleIfDone();
  }

  /** Peak number of simultaneous extra jobs. */
  private get extraBudget(): number {
    return Math.max(1, this.concurrency - 1);
  }

  private pump(): void {
    for (;;) {
      if (this.waiting.length > 0 && this.runningPrimary < this.concurrency) {
        this.start(this.waiting.shift() as QueueJob, 'primary');
      } else if (this.waiting.length === 0 && this.waitingExtra.length > 0 && this.runningExtra < this.extraBudget) {
        this.start(this.waitingExtra.shift() as QueueJob, 'extra');
      } else return;
    }
  }

  private start(run: QueueJob, priority: QueuePriority): void {
    if (priority === 'primary') this.runningPrimary++;
    else this.runningExtra++;
    const signal = this.controller.signal;
    // Start asynchronously so callers can finish their own bookkeeping (e.g. send transcript.final) first.
    void Promise.resolve()
      .then(() => run(signal))
      .catch(() => {
        /* jobs report their own failures */
      })
      .finally(() => {
        if (priority === 'primary') this.runningPrimary--;
        else this.runningExtra--;
        this.pump();
        this.notifyIdleIfDone();
      });
  }

  private notifyIdleIfDone(): void {
    const ready = this.idleResolvers.filter((r) => this.pendingIn(r.scope) === 0);
    if (ready.length === 0) return;
    this.idleResolvers = this.idleResolvers.filter((r) => !ready.includes(r));
    for (const r of ready) r.resolve();
  }
}
