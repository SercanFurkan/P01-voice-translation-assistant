interface Window {
  start: number;
  count: number;
}

/** A tracked key that was seen at most this often may be forgotten when the limiter is full. */
const EVICTABLE_MAX_COUNT = 1;

/**
 * Fixed-window counter per key (login/signup per email, per IP, pairing per IP). In memory: one process, best effort.
 * Use one instance per kind of key so that a flood of one kind cannot push out the windows of another.
 *
 * The number of tracked keys is bounded by `maxKeys`. When it is full, expired windows go first, then windows of keys
 * seen at most once (forgetting those loses at most one attempt). A window that has been used repeatedly is never
 * evicted, otherwise a flood of throw-away keys would reset the limit of a targeted key. If nothing can be evicted
 * the new key is refused (fail closed: it is treated as limited).
 */
export class FixedWindowLimiter {
  private readonly windows = new Map<string, Window>();
  private lastPruneAt = -Infinity;

  constructor(
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
    private readonly maxKeys: number = 10_000,
  ) {}

  /**
   * Count one attempt for `key`. Returns 0 when it is within `max`, otherwise the milliseconds until the window
   * resets (the attempt is still counted, so hammering does not shorten the wait).
   */
  hit(key: string, max: number): number {
    const t = this.now();
    let w = this.windows.get(key);
    if (w && t - w.start >= this.windowMs) {
      this.windows.delete(key);
      w = undefined;
    }
    if (!w) {
      if (this.windows.size >= this.maxKeys && !this.makeRoom(t)) return this.windowMs; // fail closed
      w = { start: t, count: 0 };
      this.windows.set(key, w); // Map order stays oldest-window-first
    }
    w.count++;
    return w.count > max ? Math.max(1, w.start + this.windowMs - t) : 0;
  }

  reset(key: string): void {
    this.windows.delete(key);
  }

  /** Frees at least one slot; at most one full scan per second once nothing could be freed. */
  private makeRoom(t: number): boolean {
    if (t - this.lastPruneAt < 1000) return this.windows.size < this.maxKeys;
    this.lastPruneAt = t;
    for (const [k, w] of this.windows) if (t - w.start >= this.windowMs) this.windows.delete(k);
    if (this.windows.size < this.maxKeys) return true;
    for (const [k, w] of this.windows) {
      if (w.count <= EVICTABLE_MAX_COUNT) {
        this.windows.delete(k);
        return true;
      }
    }
    return false;
  }
}
