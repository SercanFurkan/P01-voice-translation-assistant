import { MAX_MEETING_PARTICIPANTS, type MeetingParticipantsMessage, type MeetingPlatform, type SpeakingEdge } from '@p01/shared';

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
/** A segment ending more than this after the data horizon is not decided yet (a "stop" edge may still be on its way). */
export const HORIZON_SLACK_MS = 300;

/**
 * Result of {@link PlatformTimeline.owner}: the one participant, nobody (diarization decides), or `wait` (the page data
 * does not reach the end of the segment yet; ask again later).
 */
export type OwnerResult = { kind: 'owner'; pid: string } | { kind: 'none' } | { kind: 'wait' };

/** Key for comparing page names: NFC, case-folded, whitespace collapsed. */
export function pageNameKey(name: string): string {
  return name.normalize('NFC').toLocaleLowerCase('und').replace(/\s+/gu, ' ').trim();
}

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
  /** Latest `at` seen (edges and roster): page data is known up to here. */
  private _horizon = Number.NEGATIVE_INFINITY;

  /** True once any meeting message arrived (fail-safe: without it nothing in the session changes). */
  get hasData(): boolean {
    return this._received;
  }

  /** Latest session ms the page data covers (−Infinity before any message). */
  get horizon(): number {
    return this._horizon;
  }

  /** Data known up to `at` (no change happened before it), e.g. from the session clock. Never moves back. */
  advanceHorizon(at: number): void {
    if (at > this._horizon) this._horizon = at;
  }

  /** Number of open (speaking right now) intervals; ≤ MAX_MEETING_PARTICIPANTS. */
  get openCount(): number {
    return this.open.size;
  }

  /** True when another current participant than `pid` shows the same page name. */
  nameIsShared(pid: string, name: string): boolean {
    const key = pageNameKey(name);
    for (const p of this.roster.values()) if (p.pid !== pid && p.name !== null && pageNameKey(p.name) === key) return true;
    return false;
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
    this.advanceHorizon(msg.at);
    return changed;
  }

  /**
   * Speaking edges (any order inside a batch). A repeated "on" keeps the first start; an "off" without "on" is ignored.
   * Edges of a pid that is not in the current roster are dropped: they create no state (bounded memory; before the
   * roster names someone, diarization decides). Returns the number of edges used.
   */
  addEdges(platform: MeetingPlatform, events: readonly SpeakingEdge[]): number {
    this._received = true;
    this.platform = platform;
    let used = 0;
    for (const e of [...events].sort((a, b) => a.at - b.at)) {
      if (!this.roster.has(e.pid)) continue;
      used++;
      this.advanceHorizon(e.at);
      if (e.speaking) {
        if (!this.open.has(e.pid) && this.open.size < MAX_MEETING_PARTICIPANTS) this.open.set(e.pid, e.at);
      } else if (this.open.has(e.pid)) {
        this.close(e.pid, e.at);
      }
    }
    return used;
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
   * The one current participant who covers ≥ `minShare` of [startMs, endMs]. Open intervals count up to the data
   * horizon only (a "stop" edge may still be on its way); a segment ending more than HORIZON_SLACK_MS after the horizon
   * is `wait`. `none` when nobody or more than one participant covers it (overlapping talk) or it has no length.
   */
  owner(startMs: number, endMs: number, offsetMs: number, minShare = PLATFORM_MIN_SHARE): OwnerResult {
    const length = endMs - startMs;
    if (!(length > 0) || !this._received) return { kind: 'none' };
    if (endMs > this._horizon + HORIZON_SLACK_MS) return { kind: 'wait' };
    const cover = new Map<string, number>();
    for (const iv of this.intervals(this._horizon, offsetMs, startMs)) {
      if (!this.roster.has(iv.pid)) continue;
      const ms = Math.min(endMs, iv.endMs) - Math.max(startMs, iv.startMs);
      if (ms > 0) cover.set(iv.pid, (cover.get(iv.pid) ?? 0) + ms);
    }
    const owners = [...cover].filter(([, ms]) => ms / length >= minShare);
    return owners.length === 1 ? { kind: 'owner', pid: owners[0]![0] } : { kind: 'none' };
  }
}
