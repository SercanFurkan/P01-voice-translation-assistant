import type { Activity } from './churn';
import { PARTICIPANTS_DEBOUNCE_MS, type MeetParticipant, type SpeakingEdge } from './contract';
import { START_DEBOUNCE_MS, STOP_DEBOUNCE_MS } from './selectors';

interface PersonState {
  speaking: boolean;
  /** First poll that saw raw speaking while not yet speaking. */
  pendingSince: number | null;
  /** First poll that saw raw silence while speaking. */
  silentSince: number | null;
  /** Start time of the current/pending turn (from the signal itself, so detection delay does not shift it). */
  onsetAt: number;
  /** Last time the signal was active. */
  lastActive: number;
}

/**
 * Flicker filter between the raw speaking signal and the edges we send: a start needs the signal for at least
 * `startMs`, a stop needs `stopMs` of silence. Edge times are the signal's own times (onset / last activity), so the
 * debounce delay does not move the interval on the timeline. Pure: the caller passes `now`.
 */
export class SpeakingDebouncer {
  private readonly people = new Map<string, PersonState>();

  constructor(
    private readonly startMs: number = START_DEBOUNCE_MS,
    private readonly stopMs: number = STOP_DEBOUNCE_MS,
  ) {}

  /** Pids that currently count as speaking (after debounce). */
  get speakingNow(): string[] {
    return [...this.people].filter(([, s]) => s.speaking).map(([pid]) => pid);
  }

  update(now: number, raw: ReadonlyMap<string, Activity>): SpeakingEdge[] {
    const edges: SpeakingEdge[] = [];
    for (const [pid, a] of raw) {
      let s = this.people.get(pid);
      if (!s) this.people.set(pid, (s = { speaking: false, pendingSince: null, silentSince: null, onsetAt: a.since, lastActive: a.last }));
      s.lastActive = Math.max(s.lastActive, a.last);
      s.silentSince = null;
      if (s.speaking) continue;
      if (s.pendingSince === null) {
        s.pendingSince = now;
        s.onsetAt = a.since;
      }
      if (now - s.pendingSince >= this.startMs) {
        s.speaking = true;
        s.pendingSince = null;
        edges.push({ pid, speaking: true, at: Math.min(s.onsetAt, now) });
      }
    }
    for (const [pid, s] of this.people) {
      if (raw.has(pid)) continue;
      s.pendingSince = null; // a one-poll blip never becomes a start
      if (!s.speaking) {
        this.people.delete(pid);
        continue;
      }
      s.silentSince ??= now;
      if (now - s.silentSince >= this.stopMs) {
        s.speaking = false;
        edges.push({ pid, speaking: false, at: Math.max(s.lastActive, s.onsetAt) });
        this.people.delete(pid);
      }
    }
    return edges;
  }

  /** The person left the call or lost their name: close the interval at the last activity. */
  drop(pid: string, now: number): SpeakingEdge[] {
    const s = this.people.get(pid);
    this.people.delete(pid);
    return s?.speaking ? [{ pid, speaking: false, at: Math.min(Math.max(s.lastActive, s.onsetAt), now) }] : [];
  }

  /** Stop/disconnect: close every open interval at `now`. */
  closeAll(now: number): SpeakingEdge[] {
    const edges: SpeakingEdge[] = [];
    for (const [pid, s] of this.people) if (s.speaking) edges.push({ pid, speaking: false, at: now });
    this.people.clear();
    return edges;
  }
}

/** Roster equality for change detection (order independent). */
export function sameRoster(a: readonly MeetParticipant[], b: readonly MeetParticipant[]): boolean {
  if (a.length !== b.length) return false;
  const key = (p: MeetParticipant) => `${p.pid}\u0000${p.name}\u0000${p.isSelf ? 1 : 0}`;
  const left = a.map(key).sort();
  const right = b.map(key).sort();
  return left.every((k, i) => k === right[i]);
}

/**
 * A roster change is reported only after it stayed the same for `debounceMs` (tiles appear before their names, layouts
 * rebuild). Returns the roster to send, or null.
 */
export class RosterDebouncer {
  private sent: MeetParticipant[] | null = null;
  private candidate: MeetParticipant[] | null = null;
  private candidateSince = 0;

  constructor(private readonly debounceMs: number = PARTICIPANTS_DEBOUNCE_MS) {}

  get lastSent(): readonly MeetParticipant[] | null {
    return this.sent;
  }

  update(now: number, roster: MeetParticipant[]): MeetParticipant[] | null {
    if (this.candidate === null || !sameRoster(this.candidate, roster)) {
      this.candidate = roster;
      this.candidateSince = now;
    }
    if (now - this.candidateSince < this.debounceMs) return null;
    if (this.sent !== null && sameRoster(this.sent, roster)) return null;
    if (this.sent === null && roster.length === 0) return null; // nothing to say yet
    this.sent = roster;
    return roster;
  }

  /** Forget what was sent (a new consumer needs the full roster again, right away if it is stable). */
  reset(): void {
    this.sent = null;
  }
}
