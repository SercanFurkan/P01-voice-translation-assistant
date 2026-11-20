/**
 * Per-session bounded-concurrency job queue for translations.
 *
 * Jobs start in FIFO order, at most `concurrency` at a time. A slow job never blocks the others
 * (no head-of-line blocking beyond the concurrency limit), so results can complete out of order.
 * Jobs receive an AbortSignal that fires on {@link abortAll}. A job's rejection is swallowed here:
 * jobs report their own outcome (the session sends translation.final / translation.failed).
 */
export type QueueJob = (signal: AbortSignal) => Promise<void>;

export class TranslationQueue {
  private readonly waiting: QueueJob[] = [];
  private running = 0;
  private controller = new AbortController();
  private idleResolvers: Array<() => void> = [];

  constructor(private readonly concurrency: number) {
    if (!Number.isInteger(concurrency) || concurrency < 1) throw new RangeError('concurrency must be a positive integer');
  }

  /** Queued + running jobs. */
  get pending(): number {
    return this.waiting.length + this.running;
  }

  get runningCount(): number {
    return this.running;
  }

  enqueue(job: QueueJob): void {
    this.waiting.push(job);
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
    this.controller.abort();
    this.controller = new AbortController();
    this.notifyIdleIfDone();
  }

  private pump(): void {
    while (this.running < this.concurrency && this.waiting.length > 0) {
      const job = this.waiting.shift()!;
      this.running++;
      const signal = this.controller.signal;
      // Start asynchronously so callers can finish their own bookkeeping (e.g. send transcript.final) first.
      void Promise.resolve()
        .then(() => job(signal))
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

  private notifyIdleIfDone(): void {
    if (this.pending !== 0) return;
    const resolvers = this.idleResolvers;
    this.idleResolvers = [];
    for (const r of resolvers) r();
  }
}
