import type {
  Bookmark,
  ErrorInfo,
  GlossaryHit,
  LanguageCode,
  MeetingNotes,
  NotesInfo,
  NotesVariantState,
  ServerMessage,
  SessionConfig,
  SessionId,
  Speaker,
  SpeechServices,
  TranscriptSegment,
} from '@p01/shared';
import type { AppConfig } from '../config';
import { errorInfo } from '../errors';
import type { Logger } from '../log';
import { attributeSegments } from '../speakers/resolve';
import { NotesUsageTotals, runNotesCall } from './notes-call';
import { isSessionLanguage } from './notes-languages';

/** What the coordinator needs from its session. */
export interface NotesHost {
  readonly id: SessionId;
  /** Mutable on purpose: `notesLanguages` grows after the meeting (POST /notes/:lang). */
  readonly config: SessionConfig;
  readonly startedAt: Date;
  endedAt(): Date | null;
  /** Live reference to the final segments (the coordinator clones before calling providers). */
  segments(): TranscriptSegment[];
  /** All speakers of the session (merged ones included). Read at call time: names and merges apply to regenerations. */
  speakers(): Speaker[];
  /** Changes on every effective speaker change; recorded at generation start to tell whether notes are stale. */
  speakersRevision(): number;
  send(message: ServerMessage): void;
  /** Persist notes.json, notes.md, transcripts and session.json. Resolves after the disk write. */
  persist(): Promise<void>;
  /** Persist only notes.json (live draft updates). */
  persistLive(): Promise<void>;
  /** Glossary entries found in `texts`, limited to `language` (ARCHITECTURE §22.2). Absent = no glossary support. */
  glossaryHits?(texts: readonly string[], language: LanguageCode): GlossaryHit[];
  /** The user's bookmarks at call time (ARCHITECTURE §22.4). Absent = none. */
  bookmarks?(): Bookmark[];
}

export interface NotesCoordinatorDeps {
  host: NotesHost;
  services: SpeechServices;
  appConfig: AppConfig;
  log: Logger;
  totals: NotesUsageTotals;
  /** The primary final notes just became ready (after `notes.ready` was sent). */
  onPrimaryReady?: (notes: MeetingNotes) => void;
}

export type RegenerateResult = 'started' | 'already_pending' | 'invalid_state';
export type LanguageRequestResult = 'ready' | 'started' | 'unsupported' | 'invalid_state';

/** Extra time on top of the provider's own timeout before the backend gives up. */
export const NOTES_SAFETY_MARGIN_MS = 5000;

const EMPTY_ERROR = (): ErrorInfo => errorInfo('TRANSCRIPT_EMPTY', 'Nothing was transcribed, so there are no notes to write.');

/**
 * Final notes of one session (ARCHITECTURE §12.2, §12.10).
 *
 * - The primary language is generated once at a time (single flight); the other languages are translated from it,
 *   sequentially, one call in flight.
 * - Every state change is persisted first, then `notes.ready` (if there is content), then `notes.status`.
 * - `epoch` invalidates results of older runs (regenerate, dispose).
 */
export class NotesCoordinator {
  private variants: NotesVariantState[];
  private final = new Map<LanguageCode, MeetingNotes>();
  private live: MeetingNotes | null = null;
  private epoch = 0;
  private abort = new AbortController();
  private pumping: number | null = null;
  private readonly running = new Set<Promise<void>>();
  private chain: Promise<void> = Promise.resolve();
  private disposed = false;
  /** Languages whose ready state is already on disk; only these are exposed as `ready` (REST/WS). */
  private published = new Set<LanguageCode>();
  /** `speakersRevision` the current final notes were (or are being) generated from; null = unknown (old sessions). */
  private genRevision: number | null = null;
  /** The post-meeting speaker pass runs (ARCHITECTURE §17.13); in-memory only. */
  private speakerPassRunning = false;

  constructor(private readonly deps: NotesCoordinatorDeps) {
    this.variants = deps.host.config.notesLanguages.map((language, i) => ({
      language,
      origin: i === 0 ? 'generated' : 'translated',
      status: 'not_started',
      error: null,
    }));
  }

  /* ---- state ---- */

  /** Rebuild from a stored session (no calls, no messages). */
  restore(info: NotesInfo, finals: MeetingNotes[], live: MeetingNotes | null, speakersRevision: number | null = null): void {
    this.genRevision = speakersRevision;
    this.variants = structuredClone(info.variants);
    this.final = new Map(finals.map((n) => [n.language, structuredClone(n)]));
    this.live = live ? structuredClone(live) : null;
    this.published = new Set(this.variants.filter((v) => v.status === 'ready').map((v) => v.language));
  }

  /**
   * Public state. A variant that just became ready is reported `pending` until its files are renamed into place.
   * `forDisk` returns the in-memory truth (used by the persist itself).
   */
  info(forDisk = false): NotesInfo {
    const variants = structuredClone(this.variants);
    if (!forDisk) {
      for (const v of variants) if (v.status === 'ready' && !this.published.has(v.language)) v.status = 'pending';
    }
    // The speaker pass flag is a live hint only (ARCHITECTURE §17.13): never written to disk.
    return !forDisk && this.speakerPassRunning ? { variants, speakerPass: 'running' } : { variants };
  }

  /** True while the post-meeting speaker pass runs (the final notes wait for it). */
  get speakerPass(): boolean {
    return this.speakerPassRunning;
  }

  /** Mark the speaker pass as running (before session.ended is sent, so that message already carries it). */
  beginSpeakerPass(): void {
    this.speakerPassRunning = true;
  }

  /**
   * The speaker pass is over (applied, failed or timed out): persist (the transcripts are re-rendered with the
   * current speakers) and announce `notes.status` without the flag. Call {@link start} right after.
   */
  endSpeakerPass(): void {
    if (!this.speakerPassRunning) return;
    this.speakerPassRunning = false;
    if (!this.disposed) this.commit();
  }

  /** The speakers revision the final notes come from (persisted in notes.json), or null when unknown. */
  get generatedRevision(): number | null {
    return this.genRevision;
  }

  /**
   * True when some final variant is `ready` or `pending` and was generated from an older speakers revision than
   * `current` (a rename or merge happened after generation started). Unknown revision counts as -1.
   */
  isStale(current: number): boolean {
    // During the speaker pass the final notes have not started: they will use the speakers as they are then.
    if (this.speakerPassRunning) return false;
    if (!this.variants.some((v) => v.status === 'ready' || v.status === 'pending')) return false;
    return (this.genRevision ?? -1) < current;
  }

  /** Ready final variants in variants order. */
  finalNotes(forDisk = false): MeetingNotes[] {
    const out: MeetingNotes[] = [];
    for (const v of this.variants) {
      const visible = v.status === 'ready' && (forDisk || this.published.has(v.language));
      const n = visible ? this.final.get(v.language) : undefined;
      if (n) out.push(structuredClone(n));
    }
    return out;
  }

  liveNotes(): MeetingNotes | null {
    return this.live ? structuredClone(this.live) : null;
  }

  private get primary(): NotesVariantState {
    return this.variants[0]!;
  }

  private variantFor(language: LanguageCode): NotesVariantState | undefined {
    return this.variants.find((v) => v.language === language);
  }

  /** True while any variant is pending (tests, eviction). */
  get isBusy(): boolean {
    return this.variants.some((v) => v.status === 'pending');
  }

  /* ---- live draft (BN5 scheduler) ---- */

  /** Accept a live draft. Ignored once the primary final notes are ready. */
  acceptLive(notes: MeetingNotes): boolean {
    if (this.disposed || this.primary.status === 'ready') return false;
    this.live = structuredClone(notes);
    // Persisting and announcing happen in persistLive(), which the scheduler calls right after.
    return true;
  }

  /* ---- end of meeting ---- */

  /**
   * Called when the meeting ended, before `session.ended` is sent. Sets the initial states:
   * all pending, or `not_started` on server shutdown, or primary failed TRANSCRIPT_EMPTY for an empty meeting.
   * Returns true if generation should start (call {@link start} after session.ended was sent).
   */
  prepareEnd(skip: boolean): boolean {
    this.final.clear();
    this.published.clear();
    if (skip) {
      this.setAll('not_started');
      return false;
    }
    if (this.deps.host.segments().length === 0) {
      this.setAll('not_started');
      this.primary.status = 'failed';
      this.primary.error = EMPTY_ERROR();
      return false;
    }
    this.setAll('pending');
    this.genRevision = this.deps.host.speakersRevision();
    return true;
  }

  /** Start the primary generation (after session.ended). */
  start(): void {
    this.launchPrimary();
  }

  private setAll(status: NotesVariantState['status']): void {
    for (const v of this.variants) {
      v.status = status;
      v.error = null;
    }
  }

  /* ---- REST actions ---- */

  /** POST /notes: (re)generate the primary notes, then re-translate the other variants. */
  regenerate(): RegenerateResult {
    if (this.primary.status === 'pending') return 'already_pending';
    // Abort translations of the previous notes; their results are dropped by the epoch check.
    this.invalidateRuns();
    this.final.clear();
    this.published.clear();
    this.setAll('pending');
    this.commit();
    this.launchPrimary();
    return 'started';
  }

  /** POST /notes/:lang: translate on demand, never twice (a ready variant makes no call). */
  requestLanguage(language: LanguageCode): LanguageRequestResult {
    const { config } = this.deps.host;
    if (!isSessionLanguage(config, language)) return 'unsupported';
    const existing = this.variantFor(language);
    if (existing && existing.status === 'ready') return 'ready';
    if (existing && existing.status === 'pending') return 'started'; // already running or queued
    if (this.primary.status === 'failed' || this.primary.status === 'not_started') return 'invalid_state';
    if (existing) {
      existing.status = 'pending';
      existing.error = null;
    } else {
      config.notesLanguages.push(language);
      this.variants.push({ language, origin: 'translated', status: 'pending', error: null });
    }
    this.commit();
    this.pump();
    return 'started';
  }

  /* ---- generation ---- */

  private invalidateRuns(): void {
    this.epoch++;
    this.abort.abort();
    this.abort = new AbortController();
    this.pumping = null;
  }

  private launchPrimary(): void {
    this.genRevision = this.deps.host.speakersRevision(); // same tick as the attributeSegments() snapshot in runPrimary
    this.track(this.runPrimary(this.epoch));
  }

  private track(run: Promise<void>): void {
    const done = run.catch((err: unknown) => this.deps.log.error('notes run failed', { err })).finally(() => this.running.delete(done));
    this.running.add(done);
  }

  private async runPrimary(epoch: number): Promise<void> {
    const { host, services, appConfig, log, totals } = this.deps;
    const language = this.primary.language;
    const stored = structuredClone(host.segments());
    if (stored.length === 0) {
      this.failPrimary(EMPTY_ERROR());
      return;
    }
    // Segments carry root speaker ids; without any known speaker the request is the same as for a session without them.
    const { segments, speakers } = attributeSegments(host.speakers(), stored);
    const glossary = host.glossaryHits?.(segments.map((s) => s.text), language) ?? [];
    const bookmarks = host.bookmarks?.() ?? [];
    const outcome = await runNotesCall(
      (options) =>
        services.notes.generate(
          {
            sessionId: host.id,
            language,
            config: structuredClone(host.config),
            segments,
            startedAt: host.startedAt.toISOString(),
            endedAt: (host.endedAt() ?? new Date()).toISOString(),
            ...(speakers.length > 0 ? { speakers } : {}),
            ...(glossary.length > 0 ? { glossary } : {}),
            ...(bookmarks.length > 0 ? { bookmarks } : {}),
          },
          options,
        ),
      {
        kind: 'final',
        model: services.notes.model,
        log,
        totals,
        timeoutMs: appConfig.notesTimeoutMs + NOTES_SAFETY_MARGIN_MS,
        timeoutCode: 'NOTES_TIMEOUT',
        failureCode: 'NOTES_FAILED',
        cancel: this.abort.signal,
      },
    );
    if (epoch !== this.epoch || this.disposed) return;
    if (!outcome.ok) {
      this.failPrimary(outcome.error);
      return;
    }
    this.final.set(language, outcome.value);
    this.primary.status = 'ready';
    this.primary.error = null;
    this.commit(outcome.value);
    this.pump();
  }

  private failPrimary(error: ErrorInfo): void {
    this.final.clear();
    this.published.clear();
    this.primary.status = 'failed';
    this.primary.error = error;
    for (const v of this.variants.slice(1)) {
      v.status = 'not_started';
      v.error = null;
    }
    this.deps.log.warn('final notes failed', { code: error.code });
    this.commit();
  }

  private pump(): void {
    const epoch = this.epoch;
    if (this.pumping === epoch || this.disposed) return;
    this.pumping = epoch;
    this.track(
      this.runPump(epoch).finally(() => {
        if (this.pumping === epoch) this.pumping = null;
      }),
    );
  }

  private async runPump(epoch: number): Promise<void> {
    const { services, appConfig, log, totals } = this.deps;
    while (epoch === this.epoch && !this.disposed) {
      const source = this.final.get(this.primary.language);
      if (this.primary.status !== 'ready' || !source) return;
      const next = this.variants.slice(1).find((v) => v.status === 'pending');
      if (!next) return;
      const glossary = this.deps.host.glossaryHits?.(notesTexts(source), next.language) ?? [];
      const outcome = await runNotesCall(
        (options) =>
          services.notesTranslator.translateNotes(
            { notes: structuredClone(source), targetLanguage: next.language, ...(glossary.length > 0 ? { glossary } : {}) },
            options,
          ),
        {
          kind: 'translation',
          model: services.notesTranslator.model,
          log,
          totals,
          // The provider retries once, so two attempts plus the margin.
          timeoutMs: appConfig.notesTranslationTimeoutMs * 2 + NOTES_SAFETY_MARGIN_MS,
          timeoutCode: 'NOTES_TIMEOUT',
          failureCode: 'NOTES_TRANSLATION_FAILED',
          cancel: this.abort.signal,
        },
      );
      if (epoch !== this.epoch || this.disposed) return;
      if (outcome.ok) {
        this.final.set(next.language, outcome.value);
        next.status = 'ready';
        next.error = null;
        this.commit(outcome.value);
      } else {
        next.status = 'failed';
        next.error = outcome.error;
        log.warn('notes translation failed', { code: outcome.error.code, language: next.language });
        this.commit();
      }
    }
  }

  /* ---- persistence + messages ---- */

  /**
   * Persist, then announce: `notes.ready` (when a variant just became ready) strictly before `notes.status`.
   * Commits are serialized so messages keep the order of the state changes.
   */
  private commit(ready?: MeetingNotes): void {
    const readyCopy = ready ? structuredClone(ready) : null;
    const epoch = this.epoch; // a regenerate/dispose while persisting makes this commit stale
    const info = this.info(true); // the state of THIS change, not whatever it is when the disk write finishes
    this.chain = this.chain
      .then(async () => {
        await this.deps.host.persist();
        if (this.disposed || epoch !== this.epoch) return;
        for (const v of info.variants) if (v.status === 'ready') this.published.add(v.language);
        if (readyCopy) this.deps.host.send({ type: 'notes.ready', sessionId: this.deps.host.id, notes: readyCopy });
        this.deps.host.send({ type: 'notes.status', sessionId: this.deps.host.id, notes: info });
        // Secondary (translated) variants never trigger it; a regenerated primary does, with its new generatedAt.
        if (readyCopy && readyCopy.language === this.primary.language) this.deps.onPrimaryReady?.(structuredClone(readyCopy));
      })
      .catch((err: unknown) => this.deps.log.error('notes commit failed', { err }));
  }

  /**
   * Persist the live draft through the ordered chain, then announce it (`notes.live`, §12.2: persist first).
   * After a failed primary the draft is the only content, so notes.md is rewritten too (full persist).
   */
  persistLive(): Promise<void> {
    const host = this.deps.host;
    this.chain = this.chain
      .then(async () => {
        if (this.primary.status === 'failed') await host.persist();
        else await host.persistLive();
        if (this.disposed || !this.live || this.primary.status === 'ready') return;
        host.send({ type: 'notes.live', sessionId: host.id, notes: structuredClone(this.live) });
      })
      .catch((err: unknown) => this.deps.log.error('notes persist failed', { err }));
    return this.chain;
  }

  /** Resolves when no notes work is running and all commits are written (tests, shutdown). */
  async settled(): Promise<void> {
    while (this.running.size > 0) await Promise.all([...this.running]);
    await this.chain;
  }

  /** Abort in-flight calls; later results are dropped. */
  dispose(): void {
    this.disposed = true;
    this.epoch++;
    this.abort.abort();
  }
}

/** Every text of the notes the translator will see (for glossary matching). */
export function notesTexts(notes: MeetingNotes): string[] {
  return [
    notes.title,
    notes.overview,
    ...(notes.keywords ?? []),
    ...notes.keyPoints.map((i) => i.text),
    ...notes.decisions.map((i) => i.text),
    ...notes.actionItems.map((a) => a.task),
    ...notes.openQuestions.map((i) => i.text),
    ...(notes.moments ?? []).map((m) => m.text),
  ];
}
