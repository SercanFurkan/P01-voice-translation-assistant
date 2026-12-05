/**
 * Per-session bounded-concurrency job queue for translations.
 *
 * Jobs start in FIFO order, at most `concurrency` at a time. A slow job never blocks the others
 * (no head-of-line blocking beyond the concurrency limit), so results can complete out of order.
 *
 * Two priorities (ARCHITECTURE §22.1): a waiting `primary` job always starts before any waiting `extra` job, and an
 * `extra` job only starts while at least one slot stays free afterwards, so a primary job that arrives while extras are
 * running finds a free slot (concurrency 1 cannot reserve a slot: extras then run only on an idle queue). The primary
 * translation keeps its latency budget whatever the extras do.
 * Jobs receive an AbortSignal that fires on {@link abortAll}. A job's rejection is swallowed here:
 * jobs report their own outcome (the session sends translation.final / translation.failed).
 */
export type QueueJob = (signal: AbortSignal) => Promise<void>;
export type QueuePriority = 'primary' | 'extra';

export class TranslationQueue {
  private readonly waiting: QueueJob[] = [];
  private readonly waitingExtra: QueueJob[] = [];
  private running = 0;

  private controller = new AbortController();
  private idleResolvers: Array<() => void> = [];

  constructor(private readonly concurrency: number) {
    if (!Number.isInteger(concurrency) || concurrency < 1) throw new RangeError('concurrency must be a positive integer');
  }

  /** Queued + running jobs. */
  get pending(): number {
    return this.waiting.length + this.waitingExtra.length + this.running;
  }

  get runningCount(): number {
    return this.running;
  }

  enqueue(job: QueueJob, priority: QueuePriority = 'primary'): void {
    (priority === 'primary' ? this.waiting : this.waitingExtra).push(job);
    this.pump();
  }

  /** Resolves when no job is queued or running. */
  idle(): Promise<void> {
    if (this.pending === 0) return Promise.resolve();
    return new Promise((resolve) => this.idleResolvers.push(resolve));
  }

  /** Resolves true if the queue became idle within `timeoutMs`, false on timeout. */
  async drain(timeoutMs: number): Promise<boolean> {
    if (this.pending === 0) return true;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), timeoutMs);
    });
    try {
      return await Promise.race([this.idle().then(() => true as const), timeout]);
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

  private pump(): void {
    while (this.running < this.concurrency) {
      let job = this.waiting.shift();
      if (job === undefined && this.mayStartExtra()) {
        job = this.waitingExtra.shift();
      }
      if (job === undefined) return;
      this.running++;
      const signal = this.controller.signal;
      const run = job;
      // Start asynchronously so callers can finish their own bookkeeping (e.g. send transcript.final) first.
      void Promise.resolve()
        .then(() => run(signal))
        .catch(() => {
          /* jobs report their own failures */
        })
        .finally(() => {
          this.running--;
          this.pump();
          this.notifyIdleIfDone();
        });
    }
  }

  private mayStartExtra(): boolean {
    return this.concurrency === 1 ? this.running === 0 : this.running < this.concurrency - 1;
  }

  private notifyIdleIfDone(): void {
    if (this.pending !== 0) return;
    const resolvers = this.idleResolvers;
    this.idleResolvers = [];
    for (const r of resolvers) r();
  }
}
