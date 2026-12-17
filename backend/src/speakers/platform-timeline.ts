import type { MeetingParticipantsMessage, MeetingPlatform, SpeakingEdge } from '@p01/shared';

/*
 * Who the meeting page showed as speaking, per participant, on the session audio timeline (ARCHITECTURE §16.5).
 * Memory only: the roster (names) and the speaking intervals live as long as the session object; nothing here is
 * written to disk or logged. Bounded: at most MAX_INTERVALS closed intervals (oldest dropped).
 */

export const MAX_INTERVALS = 20_000;
/** Share of a segment one participant must cover to own it. */
export const PLATFORM_MIN_SHARE = 0.6;
/** Intervals that ended this long before a segment start cannot matter any more (edges arrive in time order, ± jitter). */
const LOOKBACK_SLACK_MS = 120_000;

export interface Participant {
  pid: string;
  /** Sanitized display name; null when the page gave none. */
  name: string | null;
  isSelf: boolean;
}

export interface Interval {
  pid: string;
  startMs: number;
  endMs: number;
}

export class PlatformTimeline {
  private platform: MeetingPlatform | null = null;
  private readonly roster = new Map<string, Participant>();
  /** pid -> start of the interval that is open right now. */
  private readonly open = new Map<string, number>();
  /** Closed intervals in closing order. */
  private readonly closed: Interval[] = [];
  private _received = false;

  /** True once any meeting message arrived (fail-safe: without it nothing in the session changes). */
  get hasData(): boolean {
    return this._received;
  }

  get meetingPlatform(): MeetingPlatform | null {
    return this.platform;
  }

  participant(pid: string): Participant | undefined {
    return this.roster.get(pid);
  }

  participants(): Participant[] {
    return [...this.roster.values()];
  }

  /** Full replace of the roster. A participant that left while speaking stops speaking at `at`. Returns the pids whose name changed. */
  setParticipants(msg: MeetingParticipantsMessage): string[] {
    this._received = true;
    this.platform = msg.platform;
    const changed: string[] = [];
    const next = new Map<string, Participant>();
    for (const p of msg.participants) {
      const entry: Participant = { pid: p.pid, name: p.name === '' ? null : p.name, isSelf: p.isSelf };
      const before = this.roster.get(p.pid);
      if (before && before.name !== entry.name) changed.push(p.pid);
      next.set(p.pid, entry);
    }
    for (const pid of this.roster.keys()) if (!next.has(pid) && this.open.has(pid)) this.close(pid, msg.at);
    this.roster.clear();
    for (const [pid, p] of next) this.roster.set(pid, p);
    return changed;
  }

  /** Speaking edges (any order inside a batch). A repeated "on" keeps the first start; an "off" without "on" is ignored. */
  addEdges(platform: MeetingPlatform, events: readonly SpeakingEdge[]): void {
    this._received = true;
    this.platform = platform;
    for (const e of [...events].sort((a, b) => a.at - b.at)) {
      if (e.speaking) {
        if (!this.open.has(e.pid)) this.open.set(e.pid, e.at);
      } else if (this.open.has(e.pid)) {
        this.close(e.pid, e.at);
      }
    }
  }

  private close(pid: string, at: number): void {
    const start = this.open.get(pid)!;
    this.open.delete(pid);
    if (at <= start) return;
    this.closed.push({ pid, startMs: start, endMs: at });
    if (this.closed.length > MAX_INTERVALS) this.closed.splice(0, this.closed.length - MAX_INTERVALS);
  }

  /**
   * Every interval, open ones ending at `nowMs`, shifted back by `offsetMs` (the page's indicator lags the audio).
   * `fromMs` limits to intervals that may reach it.
   */
  intervals(nowMs: number, offsetMs: number, fromMs = -Infinity): Interval[] {
    const out: Interval[] = [];
    for (let i = this.closed.length - 1; i >= 0; i--) {
      const iv = this.closed[i]!;
      if (iv.endMs - offsetMs < fromMs - LOOKBACK_SLACK_MS) break;
      out.push({ pid: iv.pid, startMs: iv.startMs - offsetMs, endMs: iv.endMs - offsetMs });
    }
    out.reverse();
    for (const [pid, start] of this.open) {
      const end = Math.max(start, nowMs);
      out.push({ pid, startMs: start - offsetMs, endMs: end - offsetMs });
    }
    return out;
  }

  /**
   * The one participant who covers ≥ `minShare` of [startMs, endMs] (open intervals count as still speaking).
   * Null when nobody or more than one participant does (overlapping talk), or the segment has no length.
   */
  owner(startMs: number, endMs: number, offsetMs: number, minShare = PLATFORM_MIN_SHARE): string | null {
    const length = endMs - startMs;
    if (!(length > 0) || !this._received) return null;
    const cover = new Map<string, number>();
    for (const iv of this.intervals(Number.POSITIVE_INFINITY, offsetMs, startMs)) {
      const ms = Math.min(endMs, iv.endMs) - Math.max(startMs, iv.startMs);
      if (ms > 0) cover.set(iv.pid, (cover.get(iv.pid) ?? 0) + ms);
    }
    const owners = [...cover].filter(([, ms]) => ms / length >= minShare);
    return owners.length === 1 ? owners[0]![0] : null;
  }
}
