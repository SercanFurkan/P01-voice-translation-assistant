import {
  EDGE_BATCH_MS,
  MAX_EDGES_PER_MESSAGE,
  MAX_PARTICIPANTS,
  type MeetingPlatform,
  sanitizeName,
  sanitizePid,
  shortPid,
  type MeetClientMessage,
  type MeetParticipant,
  type MeetSignal,
  type SpeakingEdge,
} from '../meet/contract';
import type { Timers } from './live-connection';
import type { SessionTimeline } from './timeline';

export interface ForwarderDeps {
  timeline: SessionTimeline;
  /** Puts a message on the live socket. false = it was not sent (offline, not protocol v3, session not active). */
  send: (msg: MeetClientMessage) => boolean;
  timers: Timers;
  /** Debug sink; lines carry participant ids only, never names. */
  log?: (line: string) => void;
}

interface PendingEdge {
  pid: string;
  speaking: boolean;
  /** Wall clock; converted to the session timeline when the edge is sent (more frames are known by then). */
  wall: number;
}

/**
 * The gateway allows 20 messages a second per connection and audio frames use about half of it, so after a reconnect
 * (queue full of edges) one flush sends at most this many messages (the roster first) and the rest follows later.
 */
export const MAX_MESSAGES_PER_FLUSH = 10;
/** Pause before the rest of a capped flush goes out (keeps the average at or below 10 messages a second). */
export const CAPPED_FLUSH_PAUSE_MS = 1_000;

/** Upper bound of edges held while offline or while the gate is unknown (a 2 min outage has far fewer). */
const MAX_PENDING_EDGES = 2_000;

/**
 * Offscreen side of the Meet speaker signal (ARCHITECTURE §16, phase A): takes what the content script saw
 * (wall-clock), turns it into `meeting.participants` / `meeting.speaking` on the session timeline and sends it, if and
 * only if the server advertised `features.platformSpeakers === true` (the gate). Until the gate is known nothing is
 * sent; if it is closed everything is dropped. Edges are batched (500 ms, at most 100 per message). Open intervals are
 * closed when the connection drops and on stop, and re-opened from the page state when the connection is back.
 */
export class MeetSignalForwarder {
  private gate: boolean | null = null;
  private online = false;
  private stopped = false;
  private platform: MeetingPlatform = 'meet';
  private roster: MeetParticipant[] | null = null;
  private rosterWall = 0;
  private rosterDirty = false;
  private pending: PendingEdge[] = [];
  /** What the page says right now (who speaks). */
  private readonly current = new Set<string>();
  /** The edge stream as enqueued so far: who is "open" for the server once the queue is flushed. */
  private readonly open = new Set<string>();
  private readonly lastAt = new Map<string, number>();
  private flushTimer: unknown = null;

  constructor(private readonly deps: ForwarderDeps) {}

  /** The server's `features.platformSpeakers`. Called once per meeting, when `/api/config` answered (or failed). */
  setGate(open: boolean): void {
    this.gate = open;
    if (!open) this.clear();
    else this.scheduleFlush(0);
  }

  get gateOpen(): boolean | null {
    return this.gate;
  }

  /** A signal from the content script (untrusted: validated and sanitised here). */
  handle(signal: MeetSignal): void {
    if (this.stopped || this.gate === false) return;
    if (this.platform !== signal.platform) {
      // One tab, one platform per meeting; a different platform means a new page: start from a clean state.
      this.platform = signal.platform;
      this.pending = [];
      this.roster = null;
      this.current.clear();
      this.open.clear();
    }
    if (signal.kind === 'participants') {
      const roster = sanitizeRoster(signal.participants);
      if (!roster || !Number.isFinite(signal.at)) return;
      this.roster = roster;
      this.rosterWall = signal.at;
      this.rosterDirty = true;
      this.reconcile(this.deps.timers.now());
      this.scheduleFlush(0);
      return;
    }
    if (!Array.isArray(signal.events)) return;
    let stopQueued = false;
    for (const raw of signal.events.slice(0, MAX_EDGES_PER_MESSAGE * 10)) {
      const pid = sanitizePid(raw?.pid);
      if (!pid || typeof raw.speaking !== 'boolean' || !Number.isFinite(raw.at)) continue;
      if (raw.speaking) this.current.add(pid);
      else this.current.delete(pid);
      const before = this.pending.length;
      this.enqueue(pid, raw.speaking, raw.at);
      if (!raw.speaking && this.pending.length > before) stopQueued = true;
    }
    // A stop goes out at once: held back for the 500 ms batch, the next person's short sentence would still count as
    // the previous speaker's on the server. Starts may wait for the batch.
    if (stopQueued) this.flushNow();
    else this.scheduleFlush(EDGE_BATCH_MS);
  }

  /** The session is (re)established on the socket: resend the roster and re-open what is speaking. */
  onOnline(): void {
    this.online = true;
    if (this.roster) this.rosterDirty = true;
    this.reconcile(this.deps.timers.now());
    this.scheduleFlush(0);
  }

  /** The socket dropped: close every open interval at this moment (they are re-opened on reconnect). */
  onOffline(): void {
    this.online = false;
    const now = this.deps.timers.now();
    for (const pid of [...this.open]) this.enqueue(pid, false, now);
  }

  /** Meeting stop: close open intervals, send what is queued, then ignore everything. */
  stop(): void {
    if (this.stopped) return;
    const now = this.deps.timers.now();
    for (const pid of [...this.open]) this.enqueue(pid, false, now);
    this.flush();
    this.stopped = true;
    this.current.clear();
    this.cancelTimer();
  }

  /* ---- internals ---- */

  /** Appends an edge if it changes the model (a stream of strict start/stop pairs per pid). */
  private enqueue(pid: string, speaking: boolean, wall: number): void {
    if (speaking === this.open.has(pid)) return;
    // The server only knows the people in the roster we sent; a start for anyone else waits for the roster (reconcile).
    if (speaking && !this.roster?.some((p) => p.pid === pid)) return;
    if (speaking) this.open.add(pid);
    else this.open.delete(pid);
    this.pending.push({ pid, speaking, wall });
    if (this.pending.length > MAX_PENDING_EDGES) this.pending.splice(0, this.pending.length - MAX_PENDING_EDGES);
  }

  /** Make the enqueued stream agree with the page: roster members that speak are open, everyone else is closed. */
  private reconcile(now: number): void {
    const known = new Set(this.roster?.map((p) => p.pid) ?? []);
    for (const pid of [...this.open]) if (!known.has(pid) || !this.current.has(pid)) this.enqueue(pid, false, now);
    for (const pid of this.current) if (known.has(pid)) this.enqueue(pid, true, now);
  }

  private scheduleFlush(ms: number): void {
    if (this.flushTimer !== null || this.stopped) return;
    this.flushTimer = this.deps.timers.setTimeout(() => {
      this.flushTimer = null;
      this.flush();
    }, ms);
  }

  /** Sends what is queued right now instead of waiting for the batch timer. */
  private flushNow(): void {
    if (this.stopped) return;
    this.cancelTimer();
    this.flush();
  }

  private cancelTimer(): void {
    if (this.flushTimer !== null) this.deps.timers.clearTimeout(this.flushTimer);
    this.flushTimer = null;
  }

  private clear(): void {
    this.pending = [];
    this.roster = null;
    this.rosterDirty = false;
    this.current.clear();
    this.open.clear();
    this.cancelTimer();
  }

  private flush(): void {
    if (this.gate !== true || !this.online) return;
    let sent = 0;
    if (this.rosterDirty && this.roster) {
      const at = this.deps.timeline.toTimelineMs(this.rosterWall);
      if (at === null) return this.retryLater(); // no audio yet: the timeline does not exist
      const msg: MeetClientMessage = { type: 'meeting.participants', platform: this.platform, at, participants: this.roster };
      if (!this.deps.send(msg)) return;
      this.rosterDirty = false;
      sent++;
      this.deps.log?.(`participants sent n=${this.roster.length}`);
    }
    while (this.pending.length > 0) {
      if (sent >= MAX_MESSAGES_PER_FLUSH) return this.scheduleFlushAfterCap();
      const batch = this.pending.slice(0, MAX_EDGES_PER_MESSAGE);
      const events: SpeakingEdge[] = [];
      for (const e of batch) {
        const at = this.deps.timeline.toTimelineMs(e.wall);
        if (at === null) return this.retryLater();
        const clamped = Math.max(at, this.lastAt.get(e.pid) ?? 0);
        this.lastAt.set(e.pid, clamped);
        events.push({ pid: e.pid, speaking: e.speaking, at: clamped });
      }
      if (events.length > 0 && !this.deps.send({ type: 'meeting.speaking', platform: this.platform, events })) return;
      sent++;
      this.pending.splice(0, batch.length);
      for (const e of events) this.deps.log?.(`edge ${e.speaking ? 'start' : 'stop'} pid=${shortPid(e.pid)}`);
    }
  }

  private scheduleFlushAfterCap(): void {
    this.scheduleFlush(CAPPED_FLUSH_PAUSE_MS);
  }

  private retryLater(): void {
    this.scheduleFlush(EDGE_BATCH_MS);
  }
}

/** Contract limits and sanitising for a roster received from the content script. null = unusable. */
export function sanitizeRoster(raw: unknown): MeetParticipant[] | null {
  if (!Array.isArray(raw)) return null;
  const out: MeetParticipant[] = [];
  const seen = new Set<string>();
  for (const p of raw as Array<Partial<MeetParticipant> | null>) {
    const pid = sanitizePid(p?.pid);
    const name = sanitizeName(p?.name);
    if (!pid || !name || seen.has(pid)) continue;
    seen.add(pid);
    out.push({ pid, name, isSelf: p?.isSelf === true });
  }
  // Self first, then the rest, truncated to the contract limit.
  out.sort((a, b) => Number(b.isSelf) - Number(a.isSelf));
  return out.slice(0, MAX_PARTICIPANTS);
}
