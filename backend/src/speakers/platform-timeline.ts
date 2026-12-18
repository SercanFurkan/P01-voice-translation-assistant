import { MAX_MEETING_PARTICIPANTS, type MeetingParticipantsMessage, type MeetingPlatform, type SpeakingEdge } from '@p01/shared';

/*
 * Who the meeting page showed as speaking, per participant, on the session audio timeline (ARCHITECTURE §16.5).
 * Memory only: the roster (names) and the speaking intervals live as long as the session object; nothing here is
 * written to disk or logged. Bounded: at most MAX_INTERVALS closed intervals (oldest dropped), at most
 * MAX_DEPARTED participants remembered after they left.
 */

export const MAX_INTERVALS = 20_000;
/** Participants remembered after leaving the roster (their last sentence may still be undecided, §16.5). */
export const MAX_DEPARTED = 200;
/** Share of a segment one participant must cover to own it. */
export const PLATFORM_MIN_SHARE = 0.6;
/** Intervals that ended this long before a segment start cannot matter any more (edges arrive in time order, ± jitter). */
const LOOKBACK_SLACK_MS = 120_000;
/** A segment ending (page time) more than this after the data horizon is not decided yet (a "stop" edge may still be on its way). */
export const HORIZON_SLACK_MS = 300;
/** Dropped closed intervals are compacted away in batches (amortized O(1) per interval). */
const COMPACT_EVERY = 4096;

/**
 * Result of {@link PlatformTimeline.owner}: the one participant, nobody (diarization decides), or `wait` (the page data
 * does not reach the end of the segment yet; ask again later).
 */
export type OwnerResult = { kind: 'owner'; pid: string } | { kind: 'none' } | { kind: 'wait' };

export interface OwnerOptions {
  minShare?: number;
  /**
   * Best guess from the data known now (never `wait`): open intervals count up to the horizon only. Used for the
   * provisional speaker of a segment that waits.
   */
  provisional?: boolean;
}

/** A speaking edge; `horizon: false` = its time is not trusted to say how far the page data reaches (clamped edge). */
export type TimelineEdge = SpeakingEdge & { horizon?: boolean };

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
  /** Participants that left the roster, least recently departed first (≤ MAX_DEPARTED). */
  private readonly departed = new Map<string, Participant>();
  /** pid -> start of the interval that is open right now (roster pids only: closed when the pid leaves). */
  private readonly open = new Map<string, number>();
  /** Closed intervals in closing order; entries before `closedStart` are dropped (compacted in batches). */
  private closed: Interval[] = [];
  private closedStart = 0;
  private _received = false;
  /** Latest trusted edge `at` (or audio clock hint): page data is known up to here. */
  private _horizon = Number.NEGATIVE_INFINITY;

  /** True once any meeting message arrived (fail-safe: without it nothing in the session changes). */
  get hasData(): boolean {
    return this._received;
  }

  /** Latest session ms the page data covers (−Infinity before any edge). */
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

  /** Number of closed intervals kept; ≤ MAX_INTERVALS. */
  get closedCount(): number {
    return this.closed.length - this.closedStart;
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

  /** A participant of the current roster. */
  participant(pid: string): Participant | undefined {
    return this.roster.get(pid);
  }

  /** A current participant, or one that left recently (their segments may be decided after they left). */
  known(pid: string): Participant | undefined {
    return this.roster.get(pid) ?? this.departed.get(pid);
  }

  participants(): Participant[] {
    return [...this.roster.values()];
  }

  /**
   * Full replace of the roster. A participant that left while speaking stops speaking at `at`. The roster never moves
   * the data horizon: it is sent when the page changes, while "stop" edges arrive later and back-dated. Returns the
   * pids whose name changed.
   */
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
    for (const [pid, p] of this.roster) {
      if (next.has(pid)) continue;
      if (this.open.has(pid)) this.close(pid, msg.at);
      this.departed.delete(pid);
      this.departed.set(pid, p);
      if (this.departed.size > MAX_DEPARTED) this.departed.delete(this.departed.keys().next().value!);
    }
    for (const pid of next.keys()) this.departed.delete(pid);
    this.roster.clear();
    for (const [pid, p] of next) this.roster.set(pid, p);
    return changed;
  }

  /**
   * Speaking edges (any order inside a batch). A repeated "on" keeps the first start; an "off" without "on" is ignored.
   * Edges of a pid that is not in the current roster are dropped: they create no state (bounded memory; before the
   * roster names someone, diarization decides). An edge with `horizon: false` does not move the data horizon.
   * Returns the number of edges used.
   */
  addEdges(platform: MeetingPlatform, events: readonly TimelineEdge[]): number {
    this._received = true;
    this.platform = platform;
    let used = 0;
    for (const e of [...events].sort((a, b) => a.at - b.at)) {
      if (!this.roster.has(e.pid)) continue;
      used++;
      if (e.horizon !== false) this.advanceHorizon(e.at);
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
    if (this.closed.length - this.closedStart > MAX_INTERVALS) this.closedStart++;
    if (this.closedStart >= COMPACT_EVERY) {
      this.closed = this.closed.slice(this.closedStart);
      this.closedStart = 0;
    }
  }

  /**
   * Every interval, open ones ending at `nowMs`, shifted back by `offsetMs` (the page's indicator lags the audio).
   * `fromMs` limits to intervals that may reach it. Includes intervals of participants that left.
   */
  intervals(nowMs: number, offsetMs: number, fromMs = -Infinity): Interval[] {
    const out: Interval[] = [];
    for (let i = this.closed.length - 1; i >= this.closedStart; i--) {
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
   * True when the page data reaches the end of [startMs, endMs] (audio time): the segment end in page time
   * (`endMs + offsetMs`, the indicator lags the audio) is at most HORIZON_SLACK_MS past the horizon.
   */
  covers(endMs: number, offsetMs: number): boolean {
    return endMs + offsetMs <= this._horizon + HORIZON_SLACK_MS;
  }

  /**
   * The one participant who covers ≥ `minShare` of [startMs, endMs] (audio time; intervals shifted back by
   * `offsetMs`). A segment whose page-time end is more than HORIZON_SLACK_MS past the data horizon is `wait`.
   * Otherwise open intervals count up to max(horizon, page-time end): the page showed them speaking up to the horizon
   * and the slack is the benefit of the doubt. Closed intervals count whether or not the participant is still in the
   * roster (a leaving participant's last sentence stays theirs); open ones are roster pids by construction. `none` when
   * nobody or more than one participant covers it (overlapping talk) or it has no length. One pass, no copies.
   */
  owner(startMs: number, endMs: number, offsetMs: number, options: OwnerOptions = {}): OwnerResult {
    const minShare = options.minShare ?? PLATFORM_MIN_SHARE;
    const length = endMs - startMs;
    if (!(length > 0) || !this._received) return { kind: 'none' };
    const needed = endMs + offsetMs;
    // Nobody on the roster: no later edge can name anyone (edges of unknown pids are dropped), so decide now.
    if (options.provisional !== true && this.roster.size > 0 && !this.covers(endMs, offsetMs)) return { kind: 'wait' };
    const openUntil = options.provisional === true ? this._horizon : Math.max(this._horizon, needed);
    const cover = new Map<string, number>();
    const add = (pid: string, ivStart: number, ivEnd: number): void => {
      const ms = Math.min(endMs, ivEnd - offsetMs) - Math.max(startMs, ivStart - offsetMs);
      if (ms > 0) cover.set(pid, (cover.get(pid) ?? 0) + ms);
    };
    for (let i = this.closed.length - 1; i >= this.closedStart; i--) {
      const iv = this.closed[i]!;
      if (iv.endMs - offsetMs < startMs - LOOKBACK_SLACK_MS) break;
      add(iv.pid, iv.startMs, iv.endMs);
    }
    for (const [pid, start] of this.open) add(pid, start, Math.max(start, openUntil));
    let found: string | null = null;
    for (const [pid, ms] of cover) {
      if (ms / length < minShare) continue;
      if (found !== null) return { kind: 'none' };
      found = pid;
    }
    return found !== null ? { kind: 'owner', pid: found } : { kind: 'none' };
  }
}
