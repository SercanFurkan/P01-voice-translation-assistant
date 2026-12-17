import type { ChurnTracker, Activity } from './churn';
import type { PersonGroup, RosterScan } from './dom-reader';
import {
  ARIA_SPEAKING_NEGATIVE,
  ARIA_SPEAKING_POSITIVE,
  AUDIO_LEVEL_ATTRIBUTE,
  KNOWN_SPEAKING_CLASSES,
  METER_SELECTOR,
  METER_SILENT_CLASS,
  SPEAKING_TRUE_ATTRIBUTES,
} from './selectors';

export type StrategyId = 'attr' | 'aria' | 'meter' | 'leaf' | 'tile' | 'class';

/** What the strategies agree on right now: who looks like speaking, with first/last activity time. */
export interface RawSpeaking {
  speaking: Map<string, Activity>;
  /** Strategy ids that produced at least one speaking person this tick. */
  via: StrategyId[];
  /** A strategy lit up too many tiles at once (layout change, not speech): the tick must not change state. */
  ambiguous: boolean;
}

interface Result {
  id: StrategyId;
  /** null = the strategy has nothing to read in this DOM (its hook does not exist). */
  active: Map<string, Activity> | null;
}

/**
 * Independent speaking strategies, combined like this:
 *  - explicit (semantic attributes, aria-labels) and primary (class-mutation bursts on the voice meter / leaf meters)
 *    are OR-ed;
 *  - fallback (any burst inside the tile, known obfuscated classes) is consulted only until a primary/explicit signal
 *    has proved itself once in this call, and only when a single person lights up;
 *  - a strategy that lights more than half of the tiles (3+ tiles) at once is a layout change or a stuck class, not
 *    speech: its result is dropped and the tick is marked ambiguous.
 */
export class SpeakingDetector {
  private primaryProven = false;

  constructor(private readonly churn: ChurnTracker) {}

  detect(scan: RosterScan, now: number): RawSpeaking {
    const people = scan.people;
    const results: Result[] = [
      { id: 'attr', active: attributeSignal(people, now) },
      { id: 'aria', active: ariaSignal(people, now) },
      { id: 'meter', active: hasMeter(people) ? this.churn.meterActive(now) : null },
      { id: 'leaf', active: this.churn.leafActive(now) },
    ];
    const merged = new Map<string, Activity>();
    const via: StrategyId[] = [];
    let ambiguous = false;

    const take = (r: Result, into: Map<string, Activity>): boolean => {
      if (!r.active || r.active.size === 0) return false;
      if (tooMany(r.active.size, people.length)) {
        ambiguous = true;
        return false;
      }
      for (const [pid, a] of r.active) merge(into, pid, a);
      via.push(r.id);
      return true;
    };
    for (const r of results) take(r, merged);

    if (merged.size > 0) this.primaryProven = true;
    if (!this.primaryProven) {
      const fallback: Result[] = [
        { id: 'tile', active: this.churn.tileActive(now) },
        { id: 'class', active: classSignal(people, now) },
      ];
      const into = new Map<string, Activity>();
      for (const r of fallback) take(r, into);
      // A fallback is only believable as "exactly one speaker".
      if (into.size === 1) for (const [pid, a] of into) merge(merged, pid, a);
    }
    return { speaking: merged, via, ambiguous: ambiguous && merged.size === 0 };
  }
}

function merge(into: Map<string, Activity>, pid: string, a: Activity): void {
  const cur = into.get(pid);
  into.set(pid, cur ? { since: Math.min(cur.since, a.since), last: Math.max(cur.last, a.last) } : a);
}

/** More than half of the tiles at once (needs 3+ tiles to judge). */
function tooMany(speaking: number, people: number): boolean {
  return people >= 3 && speaking > Math.max(2, Math.ceil(people / 2));
}

function hasMeter(people: PersonGroup[]): boolean {
  return people.some((p) => p.elements.some((el) => el.querySelector(METER_SELECTOR) !== null || el.matches(METER_SELECTOR)));
}

/** Static strategies see "speaking now" with no history: first time seen = since. */
function nowOnly(pids: string[], now: number): Map<string, Activity> {
  return new Map(pids.map((pid) => [pid, { since: now, last: now }]));
}

/** `data-is-speaking="true"`, `data-speaking="true"`, `data-audio-level > 0` on the tile or inside it. */
function attributeSignal(people: PersonGroup[], now: number): Map<string, Activity> | null {
  let available = false;
  const speaking: string[] = [];
  for (const p of people) {
    let on = false;
    for (const el of p.elements) {
      for (const attr of SPEAKING_TRUE_ATTRIBUTES) {
        const holders = el.hasAttribute(attr) ? [el] : Array.from(el.querySelectorAll(`[${attr}]`));
        for (const h of holders) {
          available = true;
          if (h.getAttribute(attr) === 'true') on = true;
        }
      }
      const levelHolders = el.hasAttribute(AUDIO_LEVEL_ATTRIBUTE) ? [el] : Array.from(el.querySelectorAll(`[${AUDIO_LEVEL_ATTRIBUTE}]`));
      for (const h of levelHolders) {
        available = true;
        const level = Number.parseFloat(h.getAttribute(AUDIO_LEVEL_ATTRIBUTE) ?? '');
        if (Number.isFinite(level) && level > 0) on = true;
      }
    }
    if (on) speaking.push(p.pid);
  }
  return available ? nowOnly(speaking, now) : null;
}

/** aria-label such as "Ada is speaking" on the tile or a child. */
function ariaSignal(people: PersonGroup[], now: number): Map<string, Activity> | null {
  let available = false;
  const speaking: string[] = [];
  for (const p of people) {
    let on = false;
    for (const el of p.elements) {
      const holders = [el, ...Array.from(el.querySelectorAll('[aria-label]'))];
      for (const h of holders) {
        const label = h.getAttribute('aria-label');
        if (!label) continue;
        if (ARIA_SPEAKING_NEGATIVE.test(label)) available = true;
        else if (ARIA_SPEAKING_POSITIVE.test(label)) {
          available = true;
          on = true;
        }
      }
    }
    if (on) speaking.push(p.pid);
  }
  return available ? nowOnly(speaking, now) : null;
}

const KNOWN_CLASS_SELECTOR = KNOWN_SPEAKING_CLASSES.map((c) => `.${c}`).join(',');

/** Obfuscated class tokens (older builds); the meter's silent token only if this build actually uses it. */
function classSignal(people: PersonGroup[], now: number): Map<string, Activity> | null {
  const speaking = new Set<string>();
  const meters: Array<{ pid: string; el: Element }> = [];
  for (const p of people) {
    for (const el of p.elements) {
      if (el.matches(KNOWN_CLASS_SELECTOR) || el.querySelector(KNOWN_CLASS_SELECTOR)) speaking.add(p.pid);
      for (const m of Array.from(el.querySelectorAll(METER_SELECTOR))) meters.push({ pid: p.pid, el: m });
    }
  }
  const calibrated = meters.some((m) => m.el.classList.contains(METER_SILENT_CLASS));
  if (calibrated) for (const m of meters) if (!m.el.classList.contains(METER_SILENT_CLASS)) speaking.add(m.pid);
  return speaking.size > 0 ? nowOnly([...speaking], now) : null;
}
