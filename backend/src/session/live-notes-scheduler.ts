import type {
  Bookmark,
  GlossaryHit,
  LanguageCode,
  LiveNotesHealth,
  LiveNotesRequest,
  LiveNotesUpdater,
  MeetingNotes,
  SessionConfig,
  SessionId,
  SessionState,
  Speaker,
  TranscriptSegment,
} from '@p01/shared';
import type { Logger } from '../log';
import { attributeSegments, resolveNotesSpeakers } from '../speakers/resolve';
import { NOTES_SAFETY_MARGIN_MS } from './notes-coordinator';
import { runNotesCall, type NotesUsageTotals } from './notes-call';

/** Time source; tests replace it with a manual clock. */
export interface Clock {
  now(): number;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  setInterval: (fn, ms) => {
    const handle = setInterval(fn, ms);
    handle.unref();
    return handle;
  },
  clearInterval: (handle) => clearInterval(handle as NodeJS.Timeout),
};

/** Default tick; shortened to the interval when LIVE_NOTES_INTERVAL_MS is smaller (tests use 1000). */
export const LIVE_NOTES_TICK_MS = 5000;
/** The first update is allowed this long after the start (or the whole interval if that is shorter). */
export const LIVE_NOTES_FIRST_RUN_MS = 60_000;
/** Covered lines before the new ones that the live prompt shows (speech/notes/prompt-live LIVE_CONTEXT_LINES). */
const LIVE_GLOSSARY_CONTEXT_LINES = 3;
export const LIVE_DEGRADED_AFTER_FAILURES = 3;
export const LIVE_DOWN_AFTER_FAILURES = 6;

export interface LiveNotesHost {
  readonly id: SessionId;
  readonly config: SessionConfig;
  readonly startedAt: Date;
  state(): SessionState;
  segments(): TranscriptSegment[];
  /** All speakers of the session (merged ones included), read at call time. */
  speakers(): Speaker[];
  /** Latest accepted draft. */
  previous(): MeetingNotes | null;
  /** Hand over a fresh draft; false if it was rejected (final notes already ready). The scheduler then calls `persist()`; the host announces the draft after the write. */
  accept(notes: MeetingNotes): boolean;
  persist(): Promise<void>;
  /** Glossary entries found in `texts`, limited to `language` (ARCHITECTURE §22.2). Absent = no glossary support. */
  glossaryHits?(texts: readonly string[], language: LanguageCode): GlossaryHit[];
  /** The user's bookmarks at call time (ARCHITECTURE §22.4). Absent = none. */
  bookmarks?(): Bookmark[];
  onHealth(health: LiveNotesHealth): void;
}

export interface LiveNotesSchedulerOptions {
  host: LiveNotesHost;
  updater: LiveNotesUpdater;
  log: Logger;
  totals: NotesUsageTotals;
  intervalMs: number;
  minNewSegments: number;
  timeoutMs: number;
  clock?: Clock;
}

/**
 * Produces live notes drafts during the meeting (ARCHITECTURE §12.2, §12.10).
 *
 * A tick runs an update when: none is in flight, the meeting is `active` (not detached/ending), at least
 * `minNewSegments` final segments are not covered by the last draft, and enough time passed since the last attempt
 * (first attempt: min(60 s, interval) after the start; doubled while health is `down`).
 * Failures never touch the meeting: the previous draft stays.
 */
export class LiveNotesScheduler {
  private readonly clock: Clock;
  private handle: unknown = null;
  private startedAtMs = 0;
  private lastRunAtMs: number | null = null;
  private inFlight = false;
  private current: Promise<void> | null = null;
  private failures = 0;
  private stoppedForAuth = false;
  private abort = new AbortController();
  health: LiveNotesHealth = 'ok';
  /** Number of provider calls started (cost guard checks). */
  calls = 0;

  constructor(private readonly options: LiveNotesSchedulerOptions) {
    this.clock = options.clock ?? systemClock;
  }

  get tickMs(): number {
    return Math.min(LIVE_NOTES_TICK_MS, this.options.intervalMs);
  }

  start(): void {
    if (this.handle !== null) return;
    this.startedAtMs = this.clock.now();
    this.handle = this.clock.setInterval(() => void this.tick(), this.tickMs);
  }

  /** The meeting ended: no new updates. A call already in flight is NOT aborted. */
  stop(): void {
    if (this.handle !== null) this.clock.clearInterval(this.handle);
    this.handle = null;
  }

  /** Abort everything (session disposal). */
  dispose(): void {
    this.stop();
    this.abort.abort();
  }

  get isRunning(): boolean {
    return this.inFlight;
  }

  /** One scheduler tick. Public so tests can drive it with a fake clock. */
  async tick(): Promise<void> {
    const { host, intervalMs, minNewSegments } = this.options;
    if (this.inFlight || this.stoppedForAuth || this.handle === null) return;
    if (host.state() !== 'active') return;
    const segments = host.segments();
    const covered = host.previous()?.coveredSegmentCount ?? 0;
    if (segments.length - covered < minNewSegments) return;

    const now = this.clock.now();
    const since = this.lastRunAtMs === null ? now - this.startedAtMs : now - this.lastRunAtMs;
    const base = this.lastRunAtMs === null ? Math.min(LIVE_NOTES_FIRST_RUN_MS, intervalMs) : intervalMs;
    const required = this.health === 'down' ? base * 2 : base;
    if (since < required) return;

    const run = this.runUpdate(now);
    this.current = run;
    try {
      await run;
    } finally {
      if (this.current === run) this.current = null;
    }
  }

  private async runUpdate(now: number): Promise<void> {
    const { host, updater, log, totals, timeoutMs } = this.options;
    this.inFlight = true;
    this.lastRunAtMs = now;
    this.calls++;
    // Rendered per call: segments carry root speaker ids, and so do the ids inside the previous draft.
    const request = (): LiveNotesRequest => {
      const all = host.speakers();
      const { segments, speakers } = attributeSegments(all, structuredClone(host.segments()));
      const previous = host.previous();
      const language = host.config.notesLanguages[0]!;
      // The model only sees the uncovered tail (+ a little context): match against what it will read.
      const tail = segments.filter((s) => s.index >= Math.max(0, (previous?.coveredSegmentCount ?? 0) - LIVE_GLOSSARY_CONTEXT_LINES));
      const glossary = host.glossaryHits?.(tail.map((s) => s.text), language) ?? [];
      const bookmarks = host.bookmarks?.() ?? [];
      return {
        sessionId: host.id,
        language,
        config: structuredClone(host.config),
        segments,
        previous: previous ? resolveNotesSpeakers(structuredClone(previous), all) : null,
        startedAt: host.startedAt.toISOString(),
        ...(speakers.length > 0 ? { speakers } : {}),
        ...(glossary.length > 0 ? { glossary } : {}),
        ...(bookmarks.length > 0 ? { bookmarks } : {}),
      };
    };
    try {
      const outcome = await runNotesCall(
        (callOptions) =>
          updater.update(request(), callOptions),
        {
          kind: 'live',
          model: updater.model,
          log,
          totals,
          timeoutMs: timeoutMs + NOTES_SAFETY_MARGIN_MS,
          timeoutCode: 'NOTES_TIMEOUT',
          failureCode: 'NOTES_FAILED',
          cancel: this.abort.signal,
        },
      );
      if (this.abort.signal.aborted) return;
      if (outcome.ok) {
        this.failures = 0;
        this.setHealth('ok');
        // Rejected (primary final notes already ready) -> dropped silently.
        if (host.accept(outcome.value)) await host.persist();
        return;
      }
      this.failures++;
      if (outcome.error.code === 'LLM_AUTH_FAILED') {
        this.stoppedForAuth = true;
        this.setHealth('down');
        this.stop();
      } else if (this.failures >= LIVE_DOWN_AFTER_FAILURES) this.setHealth('down');
      else if (this.failures >= LIVE_DEGRADED_AFTER_FAILURES) this.setHealth('degraded');
    } finally {
      this.inFlight = false;
    }
  }

  private setHealth(health: LiveNotesHealth): void {
    if (this.health === health) return;
    this.health = health;
    this.options.host.onHealth(health);
  }

  /** Resolves when no update is in flight (tests, shutdown). */
  async settled(): Promise<void> {
    if (this.current) await this.current.catch(() => undefined);
  }
}
