import type { PlatformAdapter, SpeakingSource } from './adapter';
import { shortPid, type MeetParticipant, type MeetStatus, type SpeakingEdge } from './contract';
import { RosterDebouncer, SpeakingDebouncer } from './debounce';
import { toParticipants, type RosterScan } from './roster';

export interface TrackerOptions {
  adapter: PlatformAdapter;
  root: Document;
  /** `getComputedStyle` of the page window (Teams reads the speaking ring from a pseudo-element). */
  getStyle?: (el: Element, pseudo?: string) => { opacity?: string };
  /** Wall clock (`Date.now()`); tests pass a manual clock. */
  now: () => number;
  /** Roster to send (full replace), already debounced. */
  onParticipants: (participants: MeetParticipant[], at: number) => void;
  /** Debounced speaking edges. */
  onSpeaking: (events: SpeakingEdge[]) => void;
  /** Debug sink. Lines contain participant ids and strategy ids only, never names. */
  log?: (line: string) => void;
  /** Test hook: how to create the MutationObserver. */
  createObserver?: (callback: MutationCallback) => MutationObserver;
}

/** A person absent from the DOM for this long has left (Meet rebuilds the grid; one missing poll is not a leave). */
const LEAVE_GRACE_MS = 1_000;
/** A layout-wide burst is ignored for at most this long, then treated as silence. */
const AMBIGUOUS_HOLD_MS = 2_000;

/**
 * Reads a meeting page through its platform adapter: who is in the call and who speaks. Call `tick()` every POLL_MS;
 * if the platform animates through classes, the MutationObserver only records class-attribute bursts for the adapter.
 * Read-only: never writes to the page. Fail-safe: no tiles, no strategy hit, an exception while
 * reading, all mean "no signal" and nothing is emitted.
 */
export class MeetTracker {
  private readonly source: SpeakingSource;
  private readonly speaking = new SpeakingDebouncer();
  private readonly roster = new RosterDebouncer();
  private observer: MutationObserver | null = null;
  private started = false;
  private shareElements = new WeakSet<Element>();
  private selfPid: string | null = null;
  private current: MeetParticipant[] = [];
  private readonly missingSince = new Map<string, number>();
  private ambiguousSince: number | null = null;
  private lastSignalAt: number | null = null;
  private lastVia: string[] = [];
  private lastPrune = 0;
  private lastLoggedRosterSize = -1;

  constructor(private readonly opts: TrackerOptions) {
    const getStyle = opts.getStyle ?? ((el: Element, pseudo?: string) => getComputedStyle(el, pseudo));
    this.source = opts.adapter.createSource({ getStyle });
  }

  get platform() {
    return this.opts.adapter.id;
  }

  start(): void {
    if (this.observer) return;
    this.started = true;
    if (!this.opts.adapter.locateTile) return; // no class-mutation signal on this platform: polling only
    const body = this.opts.root.body ?? this.opts.root.documentElement;
    if (!body) return;
    const make = this.opts.createObserver ?? ((cb) => new MutationObserver(cb));
    this.observer = make((records) => this.onMutations(records));
    this.observer.observe(body, { subtree: true, attributes: true, attributeFilter: ['class'] });
  }

  /** Stops observing and closes every open speaking interval (via onSpeaking). */
  stop(): void {
    this.observer?.disconnect();
    this.observer = null;
    this.started = false;
    const edges = this.speaking.closeAll(this.opts.now());
    if (edges.length > 0) this.opts.onSpeaking(edges);
  }

  /** The cheap part, called from the observer. Never throws into the page. */
  private onMutations(records: MutationRecord[]): void {
    try {
      const now = this.opts.now();
      for (const r of records) {
        if (r.type !== 'attributes') continue;
        const target = r.target as Element;
        const pid = this.opts.adapter.locateTile?.(target, this.shareElements);
        if (pid) this.source.note?.(target, pid, now);
      }
    } catch {
      /* observe-only: a surprise in the DOM must never reach the page */
    }
  }

  tick(): void {
    try {
      this.tickUnsafe();
    } catch (err) {
      this.opts.log?.(`tick failed: ${err instanceof Error ? err.name : 'error'}`);
    }
  }

  private tickUnsafe(): void {
    const now = this.opts.now();
    const scan: RosterScan = this.opts.adapter.scan(this.opts.root, this.selfPid);
    this.selfPid = scan.selfPid;
    this.shareElements = new WeakSet(scan.shareElements);
    const participants = toParticipants(scan);
    const named = new Set(participants.map((p) => p.pid));
    if (scan.people.length > 0) this.lastSignalAt = now;

    // Leaves: only after a grace period, then close their speaking interval.
    for (const prev of this.current) {
      if (named.has(prev.pid)) {
        this.missingSince.delete(prev.pid);
        continue;
      }
      const since = this.missingSince.get(prev.pid) ?? now;
      this.missingSince.set(prev.pid, since);
      if (now - since >= LEAVE_GRACE_MS) {
        this.missingSince.delete(prev.pid);
        this.source.forget?.(prev.pid);
        const edges = this.speaking.drop(prev.pid, now);
        if (edges.length > 0) this.opts.onSpeaking(edges);
      }
    }
    // Keep a briefly missing person in the working roster; the roster sent to the server follows the real DOM.
    const stillMissing = this.current.filter((p) => !named.has(p.pid) && this.missingSince.has(p.pid));
    this.current = [...participants, ...stillMissing];

    const rosterToSend = this.roster.update(now, participants);
    if (rosterToSend) {
      this.opts.onParticipants(rosterToSend, now);
      if (rosterToSend.length !== this.lastLoggedRosterSize) {
        this.lastLoggedRosterSize = rosterToSend.length;
        this.opts.log?.(`roster n=${rosterToSend.length} self=${this.selfPid ? shortPid(this.selfPid) : 'none'} ids=${rosterToSend.map((p) => shortPid(p.pid)).join(',')}`);
      }
    }

    const named2 = scan.people.filter((p) => named.has(p.pid));
    const detection = this.source.detect({ ...scan, people: named2 }, now);
    if (detection.ambiguous) {
      this.ambiguousSince ??= now;
      if (now - this.ambiguousSince < AMBIGUOUS_HOLD_MS) return; // hold the state through a layout change
    } else {
      this.ambiguousSince = null;
    }
    const raw = new Map([...detection.speaking].filter(([pid]) => named.has(pid)));
    if (detection.via.join() !== this.lastVia.join()) {
      this.lastVia = detection.via;
      this.opts.log?.(`signal via=${detection.via.join(',') || 'none'}`);
    }
    const edges = this.speaking.update(now, raw);
    if (edges.length > 0) {
      for (const e of edges) this.opts.log?.(`${e.speaking ? 'start' : 'stop'} pid=${shortPid(e.pid)} via=${detection.via.join(',') || 'none'}`);
      this.opts.onSpeaking(edges);
    }
    if (now - this.lastPrune > 5_000) {
      this.lastPrune = now;
      this.source.prune?.(now);
    }
  }

  /** A new consumer needs the full state: the roster again and a start edge for everyone speaking now. */
  resync(): void {
    this.roster.reset();
    const now = this.opts.now();
    const open = this.speaking.speakingNow;
    if (open.length > 0) this.opts.onSpeaking(open.map((pid) => ({ pid, speaking: true, at: now })));
  }

  status(): MeetStatus {
    const now = this.opts.now();
    const names = new Map(this.current.map((p) => [p.pid, p.name]));
    return {
      platform: this.opts.adapter.id,
      inCall: this.started,
      participants: this.current.length,
      speaking: this.speaking.speakingNow.map((pid) => names.get(pid)).filter((n): n is string => !!n),
      strategies: [...this.lastVia],
      signalAgeMs: this.lastSignalAt === null ? null : now - this.lastSignalAt,
    };
  }
}
