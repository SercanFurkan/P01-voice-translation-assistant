import {
  LEAF_MIN_MUTATIONS,
  LEAF_WINDOW_MS,
  METER_MIN_MUTATIONS,
  METER_SELECTOR,
  METER_WINDOW_MS,
  TILE_MIN_MUTATIONS,
  TILE_WINDOW_MS,
} from './selectors';

/** First/last time of a signal that is active now. */
export interface Activity {
  since: number;
  last: number;
}

/** How long timestamps are kept (longest window is 600 ms; keep a little more for late reads). */
const KEEP_MS = 2_000;
const MAX_TIMES = 64;
const MAX_ELEMENTS = 2_000;

class Times {
  private times: number[] = [];
  add(t: number): void {
    this.times.push(t);
    if (this.times.length > MAX_TIMES) this.times.splice(0, this.times.length - MAX_TIMES);
  }
  /** Mutations inside (now - windowMs, now]. */
  within(now: number, windowMs: number): number[] {
    const cutoff = now - windowMs;
    return this.times.filter((t) => t > cutoff && t <= now);
  }
  prune(now: number): boolean {
    const cutoff = now - KEEP_MS;
    this.times = this.times.filter((t) => t > cutoff);
    return this.times.length > 0;
  }
}

/** The part of an element the tracker needs (real Elements and test fakes both fit). */
export interface ChurnTarget {
  childElementCount: number;
  textContent: string | null;
  closest(selector: string): Element | null;
}

/**
 * Records `class` attribute mutations inside participant tiles and answers "who is animating right now?". Meet draws
 * the voice indicator by changing class names about every 100 ms while a person talks, and the names are obfuscated, so
 * we count that the classes CHANGE, never which classes they are. Three kinds of burst, from specific to general:
 *  - meter: the element with the voice-indicator jsname (or inside it);
 *  - leaf: a text-less element without children (the audio meter in builds where the jsname moved);
 *  - tile: any element inside the tile (hover effects can cause a few, so the bar is higher).
 * Counted per element, so one busy button does not add up with a meter.
 */
export class ChurnTracker {
  private readonly meters = new Map<Element, { pid: string; times: Times }>();
  private readonly leaves = new Map<Element, { pid: string; times: Times }>();
  private readonly tiles = new Map<string, Times>();

  /** One class mutation on `target`, inside the tile of `pid`, at `now`. */
  note(target: Element & ChurnTarget, pid: string, now: number): void {
    const meter = target.closest(METER_SELECTOR);
    if (meter) this.bucket(this.meters, meter, pid).add(now);
    if (target.childElementCount === 0 && (target.textContent ?? '').trim() === '') this.bucket(this.leaves, target, pid).add(now);
    let t = this.tiles.get(pid);
    if (!t) this.tiles.set(pid, (t = new Times()));
    t.add(now);
  }

  meterActive(now: number): Map<string, Activity> {
    return burst(this.meters.values(), now, METER_WINDOW_MS, METER_MIN_MUTATIONS);
  }

  leafActive(now: number): Map<string, Activity> {
    return burst(this.leaves.values(), now, LEAF_WINDOW_MS, LEAF_MIN_MUTATIONS);
  }

  tileActive(now: number): Map<string, Activity> {
    const out = new Map<string, Activity>();
    for (const [pid, times] of this.tiles) {
      const inWindow = times.within(now, TILE_WINDOW_MS);
      if (inWindow.length >= TILE_MIN_MUTATIONS) out.set(pid, { since: inWindow[0]!, last: inWindow[inWindow.length - 1]! });
    }
    return out;
  }

  /** Forget everything about a participant who left. */
  forget(pid: string): void {
    this.tiles.delete(pid);
    for (const map of [this.meters, this.leaves]) for (const [el, v] of map) if (v.pid === pid) map.delete(el);
  }

  /** Drop stale entries (call now and then). */
  prune(now: number): void {
    for (const map of [this.meters, this.leaves]) {
      for (const [el, v] of map) if (!v.times.prune(now)) map.delete(el);
    }
    for (const [pid, times] of this.tiles) if (!times.prune(now)) this.tiles.delete(pid);
  }

  private bucket(map: Map<Element, { pid: string; times: Times }>, el: Element, pid: string): Times {
    let entry = map.get(el);
    if (!entry) {
      if (map.size >= MAX_ELEMENTS) {
        const oldest = map.keys().next().value;
        if (oldest) map.delete(oldest);
      }
      entry = { pid, times: new Times() };
      map.set(el, entry);
    }
    entry.pid = pid; // a recycled element can move to another tile
    return entry.times;
  }
}

function burst(entries: Iterable<{ pid: string; times: Times }>, now: number, windowMs: number, min: number): Map<string, Activity> {
  const out = new Map<string, Activity>();
  for (const { pid, times } of entries) {
    const inWindow = times.within(now, windowMs);
    if (inWindow.length < min) continue;
    const cur = out.get(pid);
    const since = inWindow[0]!;
    const last = inWindow[inWindow.length - 1]!;
    out.set(pid, cur ? { since: Math.min(cur.since, since), last: Math.max(cur.last, last) } : { since, last });
  }
  return out;
}
