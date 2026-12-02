/** Fixed-window counter per key (login/signup per email and per IP). In memory: one process, best effort. */
export class FixedWindowLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();

  constructor(
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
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
      this.windows.set(key, w);
    }
    w.count++;
    this.prune(t);
    return w.count > max ? Math.max(1, w.start + this.windowMs - t) : 0;
  }

  reset(key: string): void {
    this.windows.delete(key);
  }

  private prune(t: number): void {
    if (this.windows.size < 10_000) return;
    for (const [k, w] of this.windows) if (t - w.start >= this.windowMs) this.windows.delete(k);
  }
}
