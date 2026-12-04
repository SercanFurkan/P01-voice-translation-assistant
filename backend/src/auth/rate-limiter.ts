/**
 * Default bounds. Protected map: filling it with live windows (the only way to make the limiter fail closed) takes
 * 2 * 100 000 requests on distinct keys within one window. Fresh map: forgetting one single-use key takes 50 000 newer
 * keys. Measured heap (Node 22) with both maps full of `email:user.name<n>@example.com` keys: about 12 MB (protected)
 * + 10 MB (fresh, with its queue), i.e. 20-24 MB per limiter instance at its worst.
 */
export const RATE_LIMITER_MAX_KEYS_DEFAULT = 100_000;
export const RATE_LIMITER_MAX_FRESH_KEYS_DEFAULT = 50_000;

/** When the protected map is full, at most one sweep for expired windows per this many milliseconds. */
const SWEEP_INTERVAL_MS = 1000;

/** Slack before the fresh queue is compacted (see compactQueue). */
const QUEUE_SLACK = 1024;

interface Window {
  start: number;
  count: number;
}

/** A key hit once in its window. The same object sits in the map and in the queue; a queue entry whose object is no
 * longer the map's value for its key is stale and skipped. */
interface FreshEntry {
  key: string;
  start: number;
}

export interface FixedWindowLimiterStats {
  /** Keys hit once in their current window (evictable, oldest first). */
  fresh: number;
  /** Keys hit at least twice in their current window (never evicted while their window is live). */
  protected: number;
  /** Full sweeps of the protected map so far (each O(maxKeys); at most one per second, and only when useful). */
  sweeps: number;
}

/**
 * Fixed-window counter per key (login/signup per email, per IP, pairing per IP). In memory: one process, best effort.
 * Use one instance per kind of key so that a flood of one kind cannot push out the windows of another.
 *
 * Two bounded maps:
 * - fresh: keys seen once in their window, queued in window-start order. When full, the oldest is forgotten. A new
 *   key is therefore always admitted, so a flood of throw-away keys cannot lock out new users; a forgotten key loses
 *   only its one counted attempt, and only after `maxFreshKeys` newer keys pushed it out.
 * - protected: a key moves here on its second hit and keeps its count until its window ends, whatever else happens,
 *   so a flood of other keys can never reset a key that is being hammered. Bounded by `maxKeys`; expired windows are
 *   swept when it is full (at most once per second, and only once the earliest window can have ended) and at most
 *   once per window otherwise.
 *
 * Fail closed only when the protected map is full of live windows: the second hit of a key that is not protected yet
 * is then refused (treated as limited, not counted) until room frees up. First hits are still admitted. Filling the
 * protected map takes 2 * maxKeys requests on distinct keys within one window.
 *
 * Every hit is O(1) amortised. (A Map is not used as the FIFO: V8 rescans deleted slots at the front of a Map on each
 * `keys().next()`, which makes delete-oldest O(n).)
 */
export class FixedWindowLimiter {
  private readonly fresh = new Map<string, FreshEntry>();
  /** Fresh entries in window-start order, from `head` on; may contain stale entries (bounded, see compactQueue). */
  private queue: FreshEntry[] = [];
  private head = 0;
  private readonly protectedWindows = new Map<string, Window>();
  /** Lower bound of the window ends in the protected map: a sweep before it cannot free anything. */
  private earliestEnd = Infinity;
  private lastSweepAt = -Infinity;
  private sweeps = 0;

  constructor(
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
    private readonly maxKeys: number = RATE_LIMITER_MAX_KEYS_DEFAULT,
    private readonly maxFreshKeys: number = Math.min(maxKeys, RATE_LIMITER_MAX_FRESH_KEYS_DEFAULT),
  ) {
    if (!(windowMs > 0) || !(maxKeys >= 1) || !(maxFreshKeys >= 1)) throw new RangeError('invalid limiter bounds');
  }

  /**
   * Count one attempt for `key`. Returns 0 when it is within `max`, otherwise the milliseconds until the window
   * resets (the attempt is still counted, so hammering does not shorten the wait). When the limiter is saturated
   * (see the class comment) it returns `windowMs` without counting.
   */
  hit(key: string, max: number): number {
    const t = this.now();
    this.pruneFresh(t);
    if (t - this.lastSweepAt >= this.windowMs) this.sweep(t); // housekeeping, once per window at most

    const w = this.protectedWindows.get(key);
    if (w) {
      if (this.live(w.start, t)) {
        w.count++;
        return this.verdict(w.start, w.count, max, t);
      }
      this.protectedWindows.delete(key);
    }

    const f = this.fresh.get(key);
    if (f) {
      if (this.live(f.start, t)) {
        if (this.protectedWindows.size >= this.maxKeys && !this.makeRoom(t)) return this.windowMs; // fail closed
        this.fresh.delete(key); // its queue entry is now stale
        this.protectedWindows.set(key, { start: f.start, count: 2 });
        this.earliestEnd = Math.min(this.earliestEnd, f.start + this.windowMs);
        return this.verdict(f.start, 2, max, t);
      }
      this.fresh.delete(key);
    }

    if (this.fresh.size >= this.maxFreshKeys) this.evictOldestFresh();
    const entry: FreshEntry = { key, start: t };
    this.fresh.set(key, entry);
    this.queue.push(entry);
    if (this.queue.length - this.head > 2 * this.maxFreshKeys + QUEUE_SLACK) this.compactQueue();
    return this.verdict(t, 1, max, t);
  }

  reset(key: string): void {
    this.fresh.delete(key);
    this.protectedWindows.delete(key);
  }

  stats(): FixedWindowLimiterStats {
    return { fresh: this.fresh.size, protected: this.protectedWindows.size, sweeps: this.sweeps };
  }

  private live(start: number, t: number): boolean {
    return t - start < this.windowMs;
  }

  private verdict(start: number, count: number, max: number, t: number): number {
    return count > max ? Math.max(1, start + this.windowMs - t) : 0;
  }

  private isStale(e: FreshEntry): boolean {
    return this.fresh.get(e.key) !== e;
  }

  /** Pops stale and expired entries off the front of the queue. Each queued entry is popped once: O(1) amortised. */
  private pruneFresh(t: number): void {
    while (this.head < this.queue.length) {
      const e = this.queue[this.head]!;
      if (!this.isStale(e)) {
        if (this.live(e.start, t)) break;
        this.fresh.delete(e.key);
      }
      this.head++;
    }
    this.trimQueue();
  }

  private evictOldestFresh(): void {
    while (this.head < this.queue.length) {
      const e = this.queue[this.head++]!;
      if (!this.isStale(e)) {
        this.fresh.delete(e.key);
        break;
      }
    }
    this.trimQueue();
  }

  /** Releases the popped prefix once it is at least half of the array (O(1) amortised). */
  private trimQueue(): void {
    if (this.head === this.queue.length) {
      this.queue = [];
      this.head = 0;
    } else if (this.head > QUEUE_SLACK && this.head * 2 > this.queue.length) {
      this.queue = this.queue.slice(this.head);
      this.head = 0;
    }
  }

  /** Drops stale entries; runs after more than maxFreshKeys + slack pushes since the last time: O(1) amortised. */
  private compactQueue(): void {
    const live: FreshEntry[] = [];
    for (let i = this.head; i < this.queue.length; i++) if (!this.isStale(this.queue[i]!)) live.push(this.queue[i]!);
    this.queue = live;
    this.head = 0;
  }

  /** Called when the protected map is full; true when there is room after an (allowed) sweep. */
  private makeRoom(t: number): boolean {
    if (t < this.earliestEnd || t - this.lastSweepAt < SWEEP_INTERVAL_MS) return false;
    this.sweep(t);
    return this.protectedWindows.size < this.maxKeys;
  }

  private sweep(t: number): void {
    this.lastSweepAt = t;
    if (this.protectedWindows.size === 0) return;
    this.sweeps++;
    let earliestEnd = Infinity;
    for (const [k, w] of this.protectedWindows) {
      const end = w.start + this.windowMs;
      if (t >= end) this.protectedWindows.delete(k);
      else if (end < earliestEnd) earliestEnd = end;
    }
    this.earliestEnd = earliestEnd;
  }
}
