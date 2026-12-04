/** Fixed-window counter per key (login/signup per email and per IP). In memory: one process, best effort. */
export class FixedWindowLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();

  private lastPruneAt = -Infinity;

  constructor(
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
    /** Hard bound of tracked keys; the oldest window is evicted when full. */
    private readonly maxKeys: number = 10_000,
  ) {}

  /**
   * Count one attempt for `key`. Returns 0 when it is within `max`, otherwise the milliseconds until the window
   * resets (the attempt is still counted, so hammering does not shorten the wait).
   */
  hit(key: string, max: number): number {
    const t = this.now();
    let w = this.windows.get(key);
    if (!w || t - w.start >= this.windowMs) {
      w = { start: t, count: 0 };
      this.windows.delete(key); // re-insert so Map order stays oldest-window-first
      this.windows.set(key, w);
    }
    w.count++;
    this.prune(t);
    return w.count > max ? Math.max(1, w.start + this.windowMs - t) : 0;
  }

  reset(key: string): void {
    this.windows.delete(key);
  }

  /** Drops expired windows at most once per second, then evicts the oldest windows beyond `maxKeys`. */
  private prune(t: number): void {
    if (this.windows.size > this.maxKeys / 2 && t - this.lastPruneAt >= 1000) {
      this.lastPruneAt = t;
      for (const [k, w] of this.windows) if (t - w.start >= this.windowMs) this.windows.delete(k);
    }
    while (this.windows.size > this.maxKeys) {
      const oldest = this.windows.keys().next();
      if (oldest.done) break;
      this.windows.delete(oldest.value);
    }
  }
}
