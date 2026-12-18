import { detectSelfIntroduction } from '../speakers/self-intro';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  AUDIO_FORMAT,
  DEFAULT_BIDIRECTIONAL,
  type NotesUsage,
  type ConsentRecord,
  type ErrorInfo,
  BOOKMARK_DEFAULT_LEAD_MS,
  type Bookmark,
  type Glossary,
  type GlossaryHit,
  type LiveNotesHealth,
  type MeetingNotes,
  type NotesInfo,
  type LanguageCode,
  type MeetingParticipantsMessage,
  type MeetingSpeakingMessage,
  type ServerMessage,
  type ServerMessageV3,
  type ServiceHealth,
  type SessionConfig,
  type SessionConfigInput,
  type SessionId,
  type SessionState,
  type SpeechServices,
  type SegmentId,
  type SegmentSource,
  type SegmentTranslation,
  type SessionEndedMessage,
  type Speaker,
  type SpeakerId,
  type SpeakerOrigin,
  type SttConnectionStatus,
  type SttFinalEvent,
  type SttPartialEvent,
  type TranscriptDownloads,
  type TranscriptPartial,
  type TranscriptSegment,
} from '@p01/shared';
import type { AppConfig } from '../config';
import { AppError, errorInfo, toErrorInfo } from '../errors';
import type { Logger } from '../log';
import type { MetricsSink } from '../metrics/types';
import { estimateTokens, estimateTranslationUsage } from '../usage/prices';
import type { UsageLedger, UsageMeter } from '../usage/ledger';
import { renderNotesDocument, selectNotes } from '../export/notes-md';
import type { GlossaryRepository } from '../glossary/repository';
import { GlossaryMatcher, matcherFor } from '../glossary/matcher';
import { BookmarkService, type BookmarkResult, type Timeline } from '../bookmarks/service';
import { MemoryBookmarkRepository } from '../bookmarks/repository';
import { LevelTimeline, type LevelsRejection } from '../speakers/levels';
import { attributeSource } from '../speakers/source-attributor';
import { channelFor, LocalUserTracker } from '../speakers/local-user';
import { SpeakerRegistry, type BaseOrigin, type MergeResult, type RenameResult, type SpeakersFile } from '../speakers/registry';
import { renderTranscriptMarkdown } from '../export/transcript-md';
import { renderTranscriptText } from '../export/transcript-txt';
import type { SessionStore } from '../storage/session-store';
import { NotesCoordinator, type LanguageRequestResult, type RegenerateResult } from './notes-coordinator';
import { NotesUsageTotals } from './notes-call';
import { LiveNotesScheduler, type Clock } from './live-notes-scheduler';
import { resolveNotesLanguages } from './notes-languages';
import { SttSupervisor, type SupervisorOptions } from './stt-supervisor';
import { checkExtraTargetLanguages, extraLanguagesFor, planTranslation } from './translation-direction';
import { TranslationQueue } from './translation-queue';
import type { ClientSink, SendOptions } from './types';
import { PendingSpeakerBackfill } from './pending-speaker-backfill';
import { SessionAudioRecorder, tempAudioDir } from './audio-retention';
import { planReattribution } from '../speakers/reattribute';
import { noticeAllowsTempAudio } from '../consent/notices';
import { PlatformTimeline, pageNameKey, type OwnerResult, type Participant, type TimelineEdge } from '../speakers/platform-timeline';
import { isSelfTile, proposeSpeakerNames, type SpeakerInput } from '../speakers/name-mapper';
import { speakerIndex } from '../speakers/resolve';
import type { SessionView } from './view';

export interface SessionDeps {
  config: AppConfig;
  services: SpeechServices;
  log: Logger;
  store: SessionStore;
  /** Usage and cost records (ARCHITECTURE §21.7). Absent in unit tests. */
  usage?: UsageLedger;
  /** Counters (ARCHITECTURE §21.9). Absent in unit tests. */
  metrics?: MetricsSink;
  /** Glossaries of the database (ARCHITECTURE §22.2): read after the meeting by the notes calls. Absent in unit tests. */
  glossaries?: Pick<GlossaryRepository, 'get'>;
  /** Bookmark rules and storage (ARCHITECTURE §22.4). Absent in unit tests: an in-memory service is used. */
  bookmarks?: BookmarkService;
  /** Primary final notes ready: `view` builds the session view lazily. Errors are logged, never thrown into the session. */
  onPrimaryNotesReady?: (event: { sessionId: string; ownerId: string | null; notes: MeetingNotes; view: () => SessionView }) => void;
  /** Override the end-flow time limits (tests). */
  timeouts?: Partial<{
    sttEndMs: number;
    translationDrainMs: number;
    /** Grace for extra-language translations after the primaries drained (default EXTRA_DRAIN_GRACE_MS). */
    extraDrainMs: number;
    /** Auto-end after this many ms (default MAX_SESSION_MINUTES). */
    maxDurationMs: number;
    /** A partial must stay unchanged this long before it is translated as a draft (default 700). */
    draftStableMs: number;
  }>;
  /** Time source of the live notes scheduler (tests pass a manual clock). */
  liveNotesClock?: Clock;
  /** Override STT supervisor timing (tests). */
  supervisor?: Partial<Pick<SupervisorOptions, 'backoffMs' | 'steadyMs' | 'downAfterMs' | 'rotateAfterMs' | 'ringMs'>>;
}

export const TRANSLATION_CONTEXT_LINES = 3;
/** The live name mapper (§16.3) runs after every this many finals. */
export const NAME_MAPPER_EVERY = 10;
/** Edges stamped further ahead of the received audio than this are dropped (§16.5). */
export const MEETING_EDGE_MAX_AHEAD_MS = 5000;
/** The page sends its edges within ~2 s; no edge for this long means "no change" up to now minus this (§16.5). */
export const PAGE_QUIET_MS = 3000;
/** At most this many segments wait for page data (oldest dropped: diarization keeps them). */
const MAX_PLATFORM_PENDING = 200;
/** Max wait for the STT stream to flush its last finals when ending. */
export const STT_END_TIMEOUT_MS = 3000;
/** Max wait for in-flight translations when ending. */
export const TRANSLATION_DRAIN_TIMEOUT_MS = 5000;
/** Extra-language translations get this much extra time after the primaries are done (ARCHITECTURE §22.1). */
export const EXTRA_DRAIN_GRACE_MS = 1500;

/** TRANSLATE_PARTIALS: minimum words before a partial is worth a draft translation. */
export const DRAFT_MIN_WORDS = 6;
export const DRAFT_STABLE_MS = 700;

export type EndReason = SessionEndedMessage['reason'];
/** Consecutive translation failures before `status.translation` degrades / goes down. */
export const DEGRADED_AFTER_FAILURES = 3;
export const DOWN_AFTER_FAILURES = 10;

export function downloadsFor(id: SessionId): TranscriptDownloads {
  return {
    markdown: `/api/sessions/${id}/transcript?format=md`,
    text: `/api/sessions/${id}/transcript?format=txt`,
    notes: `/api/sessions/${id}/notes?format=md`,
  };
}

/** Apply defaults (§12.3 notes languages rule) and the server feature flags. Throws UNSUPPORTED_LANGUAGE (fatal). */
export function resolveConfig(
  input: SessionConfigInput,
  flags: { translatePartials: boolean; liveNotes: boolean; diarization: boolean },
): SessionConfig {
  const extra = checkExtraTargetLanguages(input.extraTargetLanguages, input.sourceLanguage, input.targetLanguage);
  if (!extra.ok) throw new AppError('UNSUPPORTED_LANGUAGE', extra.reason);
  const notes = resolveNotesLanguages(input.notesLanguages, input, extra.languages);
  if (!notes.ok) throw new AppError('UNSUPPORTED_LANGUAGE', notes.reason);
  return {
    sourceLanguage: input.sourceLanguage,
    targetLanguage: input.targetLanguage,
    bidirectional: input.bidirectional ?? DEFAULT_BIDIRECTIONAL,
    notesLanguages: notes.languages,
    audioSources: input.audioSources,
    translatePartials: flags.translatePartials,
    liveNotes: flags.liveNotes,
    // The per-session value only exists on v3 (the parser drops it on v2); otherwise the server default applies.
    diarization: input.diarization ?? flags.diarization,
    // Present only when there are extras (§22.1), so configs of sessions without them stay as they were.
    ...(extra.languages.length > 0 ? { extraTargetLanguages: extra.languages } : {}),
    ...(input.glossaryId !== undefined ? { glossaryId: input.glossaryId } : {}),
  };
}

export function formatSegmentId(n: number): SegmentId {
  return `seg-${String(n).padStart(6, '0')}`;
}

/** Result of {@link Session.renameSpeaker} / {@link Session.mergeSpeakers}. */
export type SpeakerChangeResult =
  | { ok: true; changed: boolean; speakers: Speaker[]; notesStale: boolean }
  | { ok: false; code: Extract<RenameResult, { ok: false }>['code'] | Extract<MergeResult, { ok: false }>['code']; reason: string };

/** Result of {@link Session.retryTranslation}. */
export type RetryResult = { ok: true } | { ok: false; error: ErrorInfo };

/** A final waiting for page data (§16.5): what its voice-separation binding needs if the page names nobody. */
interface PlatformPending {
  id: SegmentId;
  streamIndex: number;
  /** Raw diarization label of the final (memory only). */
  label: string | undefined;
}

/** One meeting. Owns the STT stream, the transcript state and the (possibly absent) client connection. */
export class Session {
  readonly id: SessionId;
  readonly resumeToken: string = randomBytes(32).toString('base64url');
  /** Owner (§14.4); set by the manager before open(), restored from disk otherwise. */
  ownerId: string | null = null;
  /** Account name of the owner (the "You" tile of the meeting page gets it, §16.3); never logged. */
  ownerName: string | null = null;
  /** Recording consent given at start (§16), or null. */
  consent: ConsentRecord | null = null;
  readonly config: SessionConfig;
  readonly startedAt: Date;
  readonly log: Logger;

  state: SessionState = 'active';
  sttStatus: SttConnectionStatus = 'connecting';
  translationHealth: ServiceHealth = 'ok';

  /** "off" when LIVE_NOTES is disabled for this session. Maintained by the live notes scheduler. */
  liveNotesHealth: LiveNotesHealth;

  endedAt: Date | null = null;
  /** Final notes (primary + translations) and the live draft. */
  readonly notes: NotesCoordinator;
  readonly notesUsage = new NotesUsageTotals();
  /** Live notes drafts; null when disabled (LIVE_NOTES=false) or for a session restored from disk. */
  readonly liveScheduler: LiveNotesScheduler | null;

  /** Final segments in index order. */
  readonly segments: TranscriptSegment[] = [];
  /** The currently open partial (last non-empty), or null. */
  partial: TranscriptPartial | null = null;

  /** Speakers of this session (labels bound per STT stream, names, merges). */
  readonly speakers: SpeakerRegistry;
  /** The bookmark service of this session (the shared one, or an in-memory one in unit tests). */
  private readonly bookmarks: BookmarkService;
  /** Matcher of the glossary snapshot taken at start (§22.2); null without a glossary. */
  private liveMatcher: GlossaryMatcher | null = null;
  /** Stored glossary as read after the meeting, cached per `updatedAt`. */
  private storedMatcher: { updatedAt: string; matcher: GlossaryMatcher | null } | null = null;
  /** audio.levels hint (§17.7): memory only, never stored or logged. */
  private readonly levels = new LevelTimeline();
  private readonly localUser = new LocalUserTracker();
  /** Finals whose label waits for MIN_SPEAKER_AUDIO_MS; backfilled when the label becomes a speaker (§17.5). */
  private readonly pendingBackfill = new PendingSpeakerBackfill();
  /** Who the meeting page shows as speaking (§16.5); memory only, never stored or logged. */
  readonly platform = new PlatformTimeline();
  /** Segments whose page data did not reach their end at the final: decided again later (§16.5). */
  private platformPending: PlatformPending[] = [];
  private lastPendingCheckMs = 0;
  /** Finals since the start (the live name mapper runs every NAME_MAPPER_EVERY finals). */
  private finalCount = 0;
  /** Temp audio for the post-meeting speaker pass (§17.13); null when the pass is off for this session. */
  private audio: SessionAudioRecorder | null = null;
  /** Aborts a running speaker pass (dispose). */
  private speakerPassAbort: AbortController | null = null;
  /** Deletes the audio of the running pass (idempotent); set while the provider call runs. */
  private speakerPassDiscard: (() => Promise<void>) | null = null;
  /** Speaker pass + start of the final notes after `session.ended` (§17.13); null when there is none. */
  private afterEnd: Promise<void> | null = null;
  /** Deletion of the temp audio once the provider call settled (it may outlive a timed-out pass). */
  private audioCleanup: Promise<void> | null = null;

  private sink: ClientSink | null;
  private supervisor: SttSupervisor | null = null;
  /** True once session.started was sent (status changes before that are folded into the first status). */
  private announced = false;
  private graceTimer: NodeJS.Timeout | undefined;
  private draftTimer: NodeJS.Timeout | undefined;
  private draftInFlight = false;
  private draftAbort = new AbortController();
  private maxDurationTimer: NodeJS.Timeout | undefined;
  private readonly queue: TranslationQueue;
  private readonly segmentsById = new Map<SegmentId, TranscriptSegment>();
  private nextSegmentNumber = 1;
  /** Id allocated for the open (not yet final) segment. Survives empty partials. */
  private openSegmentId: SegmentId | null = null;
  private partialRevision = 0;
  private consecutiveTranslationFailures = 0;
  private readonly pipelineSamples: number[] = [];
  private storageWarned = false;
  private restoredDurationMs: number | null = null;
  private endReason: string | null = null;
  private disposed = false;
  /** Why the session ended; null while it runs. */
  get endedReason(): string | null {
    return this.endReason;
  }
  private endPromise: Promise<void> | null = null;
  /** Set when the session reached a terminal state (ended/failed); the manager schedules eviction. */
  onTerminal: ((session: Session) => void) | null = null;

  /**
   * @param restore  When given, the session is rebuilt read-only from disk (no STT stream, no client):
   *                 it keeps the stored id, config, segments, notes and terminal state.
   */
  constructor(
    input: SessionConfigInput,
    sink: ClientSink | null,
    protected readonly deps: SessionDeps,
    restore?: SessionView,
  ) {
    this.id = restore?.sessionId ?? randomUUID();
    this.bookmarks = deps.bookmarks ?? new BookmarkService(new MemoryBookmarkRepository());
    this.startedAt = restore ? new Date(restore.startedAt) : new Date();
    this.config = restore ? restore.config : resolveConfig(input, deps.config);
    this.sink = sink;
    this.log = deps.log.child({ sessionId: this.id });
    this.notesUsage.observer = (e) => {
      this.meter()?.addNotes(e.kind, e.model, e.usage, this.estimateNotesInput(e.kind));
      deps.metrics?.notesCall(e.kind, e.error === null);
      if (e.error !== null) deps.metrics?.error(e.error);
      if (this.disposed) deps.usage?.release(this.id);
    };
    this.speakers = restore ? restoreRegistry(restore, this.log) : new SpeakerRegistry({ log: this.log });
    this.queue = new TranslationQueue(deps.config.translationConcurrency);
    this.liveNotesHealth = this.config.liveNotes ? 'ok' : 'off';
    this.notes = new NotesCoordinator({
      host: {
        id: this.id,
        config: this.config,
        startedAt: this.startedAt,
        endedAt: () => this.endedAt,
        segments: () => this.segments,
        speakers: () => this.speakers.list(),
        speakersRevision: () => this.speakers.revision,
        send: (m) => this.send(m),
        persist: () => this.persistNotes(),
        persistLive: () => this.persistLiveNotes(),
        glossaryHits: (texts, language) => this.glossaryHits(texts, language),
        bookmarks: () => this.bookmarks.list(this.id),
      },
      services: deps.services,
      appConfig: deps.config,
      log: this.log,
      totals: this.notesUsage,
      onPrimaryReady: (notes) => {
        try {
          deps.onPrimaryNotesReady?.({ sessionId: this.id, ownerId: this.ownerId, notes, view: () => this.view() });
        } catch (err) {
          this.log.error('primary notes hook failed', { err });
        }
      },
    });
    this.liveScheduler =
      !restore && this.config.liveNotes
        ? new LiveNotesScheduler({
            host: {
              id: this.id,
              config: this.config,
              startedAt: this.startedAt,
              state: () => this.state,
              segments: () => this.segments,
              speakers: () => this.speakers.list(),
              previous: () => this.notes.liveNotes(),
              accept: (n) => this.notes.acceptLive(n),
              persist: () => this.notes.persistLive(),
              glossaryHits: (texts, language) => this.glossaryHits(texts, language),
              bookmarks: () => this.bookmarks.list(this.id),
              onHealth: (h) => {
                this.liveNotesHealth = h;
                if (this.announced) this.sendStatus();
              },
            },
            updater: deps.services.liveNotes,
            log: this.log,
            totals: this.notesUsage,
            intervalMs: deps.config.liveNotesIntervalMs,
            minNewSegments: deps.config.liveNotesMinNewSegments,
            timeoutMs: deps.config.liveNotesTimeoutMs,
            ...(deps.liveNotesClock ? { clock: deps.liveNotesClock } : {}),
          })
        : null;
    if (restore) {
      this.ownerId = restore.ownerId ?? null;
      this.consent = restore.consent ?? null;
      this.state = restore.state;
      this.endedAt = restore.endedAt ? new Date(restore.endedAt) : null;
      this.endReason = restore.endReason;
      this.notes.restore(restore.notes, restore.finalNotes, restore.liveNotes, restore.notesSpeakersRevision ?? null);
      this.liveNotesHealth = 'off'; // a restored session never produces live drafts
      for (const seg of restore.segments) {
        this.segments.push(seg);
        this.segmentsById.set(seg.id, seg);
      }
      this.nextSegmentNumber = this.segments.length + 1;
      this.sttStatus = 'down';
      this.restoredDurationMs = restore.durationMs;
    }
  }

  static restore(view: SessionView, deps: SessionDeps): Session {
    return new Session(view.config, null, deps, view);
  }

  /* ------------------------------------------------------------------ */
  /* Lifecycle                                                           */
  /* ------------------------------------------------------------------ */

  /** Input-only estimate for a notes call that reported no usage (failed, timed out or aborted calls cost money too). */
  private estimateNotesInput(kind: 'live' | 'final' | 'translation'): NotesUsage {
    if (kind === 'translation') return { inputTokens: 1500, outputTokens: 0 };
    let tokens = 150;
    for (const seg of this.segments) tokens += estimateTokens(seg.text);
    return { inputTokens: tokens, outputTokens: 0 };
  }

  /** Usage meter of this session (same object per id); null without a ledger. */
  private meter(isNew = false): UsageMeter | null {
    return this.deps.usage?.meter(this.id, this.ownerId, this.startedAt.getTime(), isNew) ?? null;
  }

  /** Open the STT stream, then announce the session. Throws an ErrorInfo-shaped error on failure. */
  async open(): Promise<void> {
    const { services } = this.deps;
    this.supervisor = this.createSupervisor(this.config.diarization === true);
    try {
      await this.supervisor.start();
    } catch (err) {
      // A model or account without speaker labels must never block a meeting: retry once without diarization.
      if (this.config.diarization !== true || toErrorInfo(err).code !== 'STT_BAD_REQUEST') throw err;
      this.log.warn('speech service rejected speaker labels, continuing without diarization');
      await this.supervisor.abort();
      this.config.diarization = false;
      this.supervisor = this.createSupervisor(false);
      await this.supervisor.start();
    }
    this.audio = this.createRecorder();
    this.meter(true); // a started session counts once in the daily totals
    this.armMaxDuration();
    this.liveScheduler?.start();
    void this.deps.store.init(this.view());
    this.send({
      type: 'session.started',
      sessionId: this.id,
      resumeToken: this.resumeToken,
      config: this.config,
      startedAt: this.startedAt.toISOString(),
      services: services.modes,
      downloads: downloadsFor(this.id),
    });
    this.announced = true;
    this.sendStatus();
  }

  private createSupervisor(diarization: boolean): SttSupervisor {
    const { config, services } = this.deps;
    const hints = this.config.bidirectional
      ? [this.config.sourceLanguage, this.config.targetLanguage]
      : [this.config.sourceLanguage];
    // Glossary terms help the speech service with names and jargon; the key is absent without a glossary.
    const terms = this.liveMatcher?.terms() ?? [];
    const termOptions = terms.length > 0 ? { terms } : {};
    const baseOptions = {
      ...termOptions,
      languageHints: hints,
      audio: AUDIO_FORMAT,
      maxEndpointDelayMs: config.sttMaxEndpointDelayMs,
      clientReferenceId: this.id,
    };
    return new SttSupervisor({
      provider: services.stt,
      // The provider may accept the connection and only then reject the speaker labels (STT_BAD_REQUEST on close).
      ...(diarization
        ? {
            fallback: {
              streamOptions: baseOptions,
              // Like the early path (openStream rejected): nothing is sent, the meeting simply runs without speakers.
              onFallback: (error: ErrorInfo) => {
                this.config.diarization = false;
                this.dropAudio(); // no speakers, no speaker pass
                this.log.warn('speech service rejected speaker labels after connecting, continuing without diarization', { code: error.code });
              },
            },
          }
        : {}),
      streamOptions: {
        languageHints: hints,
        audio: AUDIO_FORMAT,
        maxEndpointDelayMs: config.sttMaxEndpointDelayMs,
        clientReferenceId: this.id,
        ...termOptions,
        // Only present when on, so the options (and the provider's start message) stay as before otherwise.
        ...(diarization ? { diarization: true } : {}),
      },
      events: {
        onPartial: (e, streamIndex) => this.onSttPartial(e, streamIndex),
        onFinal: (e, streamIndex) => this.onSttFinal(e, streamIndex),
        onStatus: (status) => {
          if (status !== this.sttStatus) {
            if (status === 'reconnecting') this.deps.metrics?.sttReconnect();
            else if (status === 'down') this.deps.metrics?.sttDown();
          }
          this.sttStatus = status;
          if (this.announced) this.sendStatus();
        },
        onWarning: (error) => this.send({ type: 'error', fatal: false, error }),
      },
      log: this.log,
      ...this.deps.supervisor,
    });
  }

  /**
   * The temp audio of the post-meeting speaker pass (§17.13): only with POST_DIARIZATION, diarization on for this
   * session and a provider that can do it (never in mock mode).
   */
  private createRecorder(): SessionAudioRecorder | null {
    const { config, services } = this.deps;
    if (!config.postDiarization || this.config.diarization !== true || !services.postDiarizer) return null;
    // Participants told "no audio is kept" (old notice): keep none.
    if (!noticeAllowsTempAudio(this.consent?.noticeVersion)) return null;
    const maxBytes = config.postDiarizationMaxMinutes * 60_000 * 32;
    return new SessionAudioRecorder(tempAudioDir(config.dataDir), this.id, maxBytes, this.log);
  }

  /** Stop keeping audio and delete what was kept (idempotent). */
  private dropAudio(): void {
    const recorder = this.audio;
    this.audio = null;
    if (recorder) this.audioCleanup = recorder.discard();
  }

  /** Milliseconds of audio received so far (byte count / 32). */
  get audioMsReceived(): number {
    return this.supervisor?.totalMs ?? 0;
  }

  private armMaxDuration(): void {
    const ms = this.deps.timeouts?.maxDurationMs ?? this.deps.config.maxSessionMinutes * 60_000;
    this.maxDurationTimer = setTimeout(() => void this.end('max_duration'), ms);
    this.maxDurationTimer.unref();
  }

  get isActive(): boolean {
    return this.state === 'active';
  }

  /**
   * Store one validated audio.levels message (v3 hint, §17.7). Returns the rejection reason for a message that
   * breaks the timeline rules, otherwise null. Ignored once the session is no longer active.
   */
  addLevels(message: { fromMs: number; frameMs: unknown; mic: number[]; tab: number[] }): LevelsRejection | null {
    if (this.state !== 'active') return null;
    return this.levels.add(message, this.audioMsReceived);
  }

  /** Accepts a validated PCM frame from the client. */
  writeAudio(pcm: Uint8Array): void {
    if (this.state !== 'active') return;
    this.meter()?.addAudioMs(pcm.length / 32); // 16 kHz, 16-bit mono = 32 bytes per ms
    this.supervisor?.write(pcm);
    // The same bytes, in the same order, as the supervisor's timeline: file offset / 32 = session ms (§17.13).
    this.audio?.append(pcm);
    if (this.platformPending.length > 0 && this.audioMsReceived - this.lastPendingCheckMs >= 250) this.resolvePlatformPending(false);
  }

  /**
   * The browser connection went away. `sink` is the connection that closed; a stale sink (already replaced by a
   * newer connection) is ignored. The STT stream is flushed and closed, and the grace timer starts.
   */
  detach(sink?: ClientSink): void {
    if (sink && this.sink !== sink) return;
    this.sink = null;
    if (this.state !== 'active') return;
    this.state = 'detached';
    void this.supervisor?.pause();
    clearTimeout(this.graceTimer);
    this.graceTimer = setTimeout(() => {
      this.log.info('resume grace expired, ending session');
      void this.end('resume_timeout');
    }, this.deps.config.resumeGraceMs);
    this.graceTimer.unref();
  }

  /**
   * Attach a new connection (session.resume). Works for a detached session and also takes over a session whose
   * old socket has not been noticed as dead yet. The caller validated the resume token.
   */
  attach(sink: ClientSink): void {
    clearTimeout(this.graceTimer);
    this.graceTimer = undefined;
    const previous = this.sink;
    this.sink = sink;
    if (previous && previous !== sink) previous.close(1000, 'replaced by a new connection');
    const wasDetached = this.state === 'detached';
    if (wasDetached) this.state = 'active';
    const bookmarksNow = this.bookmarks.list(this.id);
    this.send({
      type: 'session.snapshot',
      sessionId: this.id,
      state: this.state,
      config: this.config,
      startedAt: this.startedAt.toISOString(),
      segments: structuredClone(this.segments),
      partial: this.partial ? { ...this.partial } : null,
      notes: this.notes.info(),
      liveNotes: this.notes.liveNotes(),
      finalNotes: this.notes.finalNotes(),
      services: this.deps.services.modes,
      downloads: downloadsFor(this.id),
      speakers: this.speakers.list(),
      ...(bookmarksNow.length > 0 ? { bookmarks: bookmarksNow } : {}),
    });
    // After the snapshot, so the client sees "snapshot, status(reconnecting), status(connected)".
    if (wasDetached) this.supervisor?.resume();
    this.sendStatus();
  }

  /** Release upstream resources and timers, and return any pending STT connection cleanup. */
  dispose(): Promise<void> | undefined {
    clearTimeout(this.graceTimer);
    clearTimeout(this.maxDurationTimer);
    this.liveScheduler?.dispose();
    this.notes.dispose();
    this.cancelDraft();
    this.queue.abortAll();
    this.disposed = true;
    this.speakerPassAbort?.abort(new Error('session disposed'));
    if (this.speakerPassDiscard) this.audioCleanup = this.speakerPassDiscard();
    this.dropAudio();
    this.deps.usage?.release(this.id);
    const closingStt = this.supervisor?.abort();
    this.supervisor = null;
    return closingStt;
  }

  /* ------------------------------------------------------------------ */
  /* Outgoing messages                                                   */
  /* ------------------------------------------------------------------ */

  statusMessage(): ServerMessage {
    return {
      type: 'status',
      sessionId: this.id,
      state: this.state,
      stt: this.sttStatus,
      translation: this.translationHealth,
      liveNotes: this.liveNotesHealth,
      services: this.deps.services.modes,
    };
  }

  sendStatus(): void {
    this.send(this.statusMessage());
  }

  send(message: ServerMessageV3, options?: SendOptions): void {
    this.sink?.send(message, options);
  }

  /* ------------------------------------------------------------------ */
  /* STT events -> transcript                                            */
  /* ------------------------------------------------------------------ */

  private get acceptsStt(): boolean {
    return this.state === 'active' || this.state === 'detached' || this.state === 'ending';
  }

  private allocateSegmentId(): SegmentId {
    if (this.openSegmentId === null) this.openSegmentId = formatSegmentId(this.nextSegmentNumber++);
    return this.openSegmentId;
  }

  protected onSttPartial(event: SttPartialEvent, streamIndex = 0): void {
    if (!this.acceptsStt) return;
    const text = event.text.trim();
    if (text === '') {
      // Nothing open -> nothing to clear on the client.
      if (this.openSegmentId === null || this.partial === null) return;
      this.partialRevision++;
      this.send({
        type: 'transcript.partial',
        segmentId: this.openSegmentId,
        revision: this.partialRevision,
        text: '',
        language: this.partial.language,
        startMs: this.partial.startMs,
      });
      this.partial = null;
      this.cancelDraft();
      return;
    }
    const segmentId = this.allocateSegmentId();
    this.partialRevision++;
    // Partials never create speakers (unstable labels): only a label already bound in this stream is shown.
    const speakerId = this.config.diarization === true && event.speaker !== undefined ? this.speakers.lookup(streamIndex, event.speaker) : null;
    this.partial = {
      segmentId,
      revision: this.partialRevision,
      text,
      language: event.language,
      startMs: event.startMs,
      ...(speakerId !== null ? { speakerId } : {}),
    };
    this.send({ type: 'transcript.partial', ...this.partial });
    this.scheduleDraft();
  }

  /* ---- draft translations of open partials (TRANSLATE_PARTIALS, off by default) ---- */

  private cancelDraft(): void {
    clearTimeout(this.draftTimer);
    this.draftTimer = undefined;
    this.draftAbort.abort();
    this.draftAbort = new AbortController();
    this.draftInFlight = false;
  }

  private scheduleDraft(): void {
    if (!this.config.translatePartials) return;
    clearTimeout(this.draftTimer);
    const partial = this.partial;
    if (!partial || partial.text.split(/\s+/).length < DRAFT_MIN_WORDS) return;
    this.draftTimer = setTimeout(() => void this.runDraft(partial.segmentId, partial.revision), this.deps.timeouts?.draftStableMs ?? DRAFT_STABLE_MS);
    this.draftTimer.unref();
  }

  private async runDraft(segmentId: SegmentId, revision: number): Promise<void> {
    const partial = this.partial;
    if (this.draftInFlight || !partial || partial.segmentId !== segmentId || partial.revision !== revision) return;
    const plan = planTranslation(partial.language, this.config);
    if (!plan) return;
    this.draftInFlight = true;
    const signal = this.draftAbort.signal;
    try {
      let reported: NotesUsage | null = null;
      const context = this.segments.slice(-TRANSLATION_CONTEXT_LINES).map((s) => ({ text: s.text, language: s.language }));
      const result = await this.deps.services.translator.translate(
        {
          segmentId,
          text: partial.text,
          sourceLanguage: plan.sourceLanguage,
          targetLanguage: plan.targetLanguage,
          context,
          ...this.glossaryFields(partial.text, context, plan.targetLanguage),
        },
        { signal, onUsage: (u) => void (reported = u) },
      );
      this.meter()?.addTranslation(this.deps.services.translator.model, reported, estimateTranslationUsage(partial.text, context.map((c) => c.text), result.text));
      // Only useful while that segment is still open.
      if (signal.aborted || this.partial?.segmentId !== segmentId) return;
      this.send({ type: 'translation.draft', segmentId, revision, language: plan.targetLanguage, text: result.text });
    } catch (err) {
      this.log.debug('draft translation failed', { err });
    } finally {
      this.draftInFlight = false;
    }
  }

  protected onSttFinal(event: SttFinalEvent, streamIndex = 0): void {
    if (!this.acceptsStt) return;
    const text = event.text.trim();
    if (text === '') {
      // An empty final closes nothing; just drop whatever partial is shown.
      this.onSttPartial({ text: '', language: event.language, startMs: event.startMs });
      return;
    }
    const segmentId = this.allocateSegmentId();
    this.openSegmentId = null;
    this.partialRevision = 0;
    this.partial = null;
    this.cancelDraft();

    // Ordering rule (§17.3): bind the label, persist speakers.json, announce it, and only then append and send the
    // segment that references it. All of this is synchronous, so no other message can slip in between.
    const source = this.attributeSource(event.startMs, event.endMs);
    let speakerId: SpeakerId | undefined;
    // The meeting page names the one person speaking (§16.5): that wins over voice separation. Without platform data,
    // or when nobody / several people cover the segment, everything below runs exactly as before.
    this.resolvePlatformPending(false);
    const decision = this.platformDecision(event.startMs, event.endMs);
    const waiting = decision?.kind === 'wait';
    if (decision?.kind === 'owner') speakerId = this.participantSpeaker(decision.pid) ?? undefined;
    if (waiting) {
      // Not decided yet: a provisional speaker only, no speaker is created from the label and no evidence (local user,
      // self-introduction, backfill) is collected until the decision (resolvePlatformPending).
      speakerId = this.provisionalSpeaker(event.startMs, event.endMs, streamIndex, event.speaker, source);
    } else if (speakerId === undefined) {
      speakerId = this.diarizationSpeaker(streamIndex, event.speaker, Math.max(0, event.endMs - event.startMs), source, event.startMs);
    }

    const plan = planTranslation(event.language, this.config);
    const segment: TranscriptSegment = {
      id: segmentId,
      index: this.segments.length,
      text,
      language: event.language,
      startMs: event.startMs,
      endMs: event.endMs,
      source,
      translation: plan
        ? { status: 'pending', language: plan.targetLanguage, text: null }
        : { status: 'skipped', language: this.config.targetLanguage, text: null },
      finalizedAt: new Date().toISOString(),
      ...(speakerId !== undefined ? { speakerId } : {}),
    };
    const extraLanguages = extraLanguagesFor(event.language, this.config);
    if (extraLanguages.length > 0) {
      segment.extraTranslations = extraLanguages.map((language) => ({ status: 'pending', language, text: null }));
    }
    this.segments.push(segment);
    this.segmentsById.set(segment.id, segment);
    this.send({ type: 'transcript.final', segment: structuredClone(segment) });
    void this.deps.store.appendSegment(this.id, structuredClone(segment));
    if (waiting) {
      this.platformPending.push({ id: segment.id, streamIndex, label: event.speaker });
      // Too many undecided: the oldest is decided now with what arrived.
      if (this.platformPending.length > MAX_PLATFORM_PENDING) this.settlePlatformPending(this.platformPending.shift()!, true);
    } else if (speakerId !== undefined) this.segmentAttributed(segment, 'final');
    else if (this.config.diarization === true && event.speaker !== undefined) {
      this.pendingBackfill.remember(streamIndex, event.speaker, segment.id, event.endMs);
    }
    if (++this.finalCount % NAME_MAPPER_EVERY === 0 && this.platform.hasData) {
      this.applyPlatformNames(false).catch((err: unknown) => this.log.warn('meeting page names failed', { error: err instanceof Error ? err.name : 'unknown' }));
    }
    // A bookmark made a moment ago may sit next to this line: link it and tell the client again (§22.4).
    for (const bookmark of this.bookmarks.linkLate(this.id, segment)) this.send({ type: 'moment.added', moment: bookmark });

    if (plan) this.enqueueTranslation(segment);
    for (const language of extraLanguages) this.enqueueExtraTranslation(segment, language);
  }

  /**
   * The voice-separation speaker of a final (diarization on) or the synthetic Me / Others speaker (diarization off,
   * both sources with levels): binds / creates and announces it, backfills earlier finals of a new label and collects
   * the local-user evidence. Undefined = no speaker (label still below MIN_SPEAKER_AUDIO_MS, mixed channel, cap).
   */
  private diarizationSpeaker(streamIndex: number, label: string | undefined, durationMs: number, source: SegmentSource, startMs: number): SpeakerId | undefined {
    if (this.config.diarization === true && label !== undefined) {
      const bound = this.speakers.bindFinal(streamIndex, label, durationMs);
      if (!bound) return undefined;
      if (bound.created) {
        this.log.debug('speaker created', { speakerId: bound.id, speakers: this.speakers.size, streamIndex });
        this.announceSpeakers();
        this.backfillSpeaker(streamIndex, label, bound.id, startMs);
      }
      // Diarization on: the speaker who is nearly always the mic becomes the local user (§17.7). Only real level
      // evidence counts: without levels (or with one source) `source` is just the capture default.
      if (this.channelSpeakersActive) {
        this.localUser.add(bound.id, source, durationMs);
        const rootOf = (id: SpeakerId) => this.speakers.root(id);
        const holder = this.speakers.list().find((s) => s.isLocalUser === true)?.id ?? null;
        const holderRoot = holder === null ? null : (rootOf(holder) ?? null);
        // The meeting page's own tile (§16.5) is stronger than the mic share: its speaker keeps the flag.
        const pageSelf = holderRoot !== null && this.speakers.platformSpeakerIds().has(holderRoot);
        const local = pageSelf ? null : this.localUser.candidate(rootOf, holderRoot);
        if (local !== null && this.speakers.markLocalUser(local)) this.announceSpeakers();
      }
      return bound.id;
    }
    if (this.config.diarization !== true && this.channelSpeakersActive) {
      // Diarization off, levels present: synthetic Me / Others by channel; mixed segments get no speaker.
      const which = channelFor(source);
      const bound = which ? this.speakers.channelSpeaker(which) : null;
      if (!bound) return undefined;
      if (bound.created) this.announceSpeakers();
      return bound.id;
    }
    return undefined;
  }

  /**
   * The label of `streamIndex` was just allocated as `speakerId` (by the final starting at `atMs`): give the speaker
   * to its earlier finals that were waiting for MIN_SPEAKER_AUDIO_MS (§17.5). Each one is updated in memory,
   * persisted (upsert) and re-sent as `transcript.final` with the same id, to v3 sockets only (v2 never sees
   * speakerId). Runs after `speakers.update` and before the allocating final is sent (§17.3 ordering).
   */
  private backfillSpeaker(streamIndex: number, label: string, speakerId: SpeakerId, atMs: number): void {
    for (const id of this.pendingBackfill.take(streamIndex, label, atMs)) {
      const segment = this.segmentsById.get(id);
      if (!segment || segment.speakerId !== undefined) continue;
      segment.speakerId = speakerId;
      this.send({ type: 'transcript.final', segment: structuredClone(segment) }, { v3Only: true });
      void this.deps.store.appendSegment(this.id, structuredClone(segment));
      if (this.channelSpeakersActive) this.localUser.add(speakerId, segment.source, segment.endMs - segment.startMs);
      this.segmentAttributed(segment, 'backfill');
    }
  }

  /**
   * THE hook for "segment X now has diarization speaker Y": called once per segment, right after it was sent with its
   * `speakerId`, both for a new final (`'final'`) and for an earlier final that was backfilled (`'backfill'`).
   * Per-segment speaker logic (e.g. self-introduction name detection) belongs here so it also sees backfilled lines,
   * which are often a new speaker's first words ("Hi, I'm ..."). Subclasses/tests may observe it.
   */
  protected segmentAttributed(segment: TranscriptSegment, how: 'final' | 'backfill'): void {
    void how;
    this.onSegmentSpeakerAssigned(segment);
  }

  /** True once levels arrived on a session that captures both the mic and the tab. */
  private get channelSpeakersActive(): boolean {
    return this.levels.hasLevels && this.config.audioSources.includes('mic') && this.config.audioSources.includes('tab');
  }

  /** `mic` / `tab` / `mixed` from the level hint when available, else the capture-based default. */
  private attributeSource(startMs: number, endMs: number): SegmentSource {
    const fallback = this.segmentSource();
    if (!this.channelSpeakersActive) return fallback;
    return attributeSource(this.levels.frames(startMs, endMs), this.config.audioSources, fallback);
  }

  private segmentSource(): SegmentSource {
    return this.config.audioSources.length === 1 ? this.config.audioSources[0]! : 'mixed';
  }

  /* ------------------------------------------------------------------ */
  /* Translation                                                         */
  /* ------------------------------------------------------------------ */

  private isTranslationOpen(segment: TranscriptSegment): boolean {
    const st = segment.translation?.status;
    return st === 'pending' || st === 'streaming';
  }

  private enqueueTranslation(segment: TranscriptSegment): void {
    this.queue.enqueue((signal) => this.runTranslation(segment, signal));
  }

  private contextFor(segment: TranscriptSegment): Array<{ text: string; language: LanguageCode | null }> {
    return this.segments
      .slice(Math.max(0, segment.index - TRANSLATION_CONTEXT_LINES), segment.index)
      .map((s) => ({ text: s.text, language: s.language }));
  }

  private async runTranslation(segment: TranscriptSegment, signal: AbortSignal): Promise<void> {
    const plan = planTranslation(segment.language, this.config);
    if (!plan || !this.isTranslationOpen(segment)) return;
    const startedAt = Date.now();
    let reported: NotesUsage | null = null;
    const context = this.contextFor(segment);
    try {
      const result = await this.deps.services.translator.translate(
        {
          segmentId: segment.id,
          text: segment.text,
          sourceLanguage: plan.sourceLanguage,
          targetLanguage: plan.targetLanguage,
          context,
          ...this.glossaryFields(segment.text, context, plan.targetLanguage),
        },
        {
          signal,
          onUsage: (u) => void (reported = u),
          onPartial: (textSoFar) => {
            if (!this.isTranslationOpen(segment) || textSoFar === '') return;
            segment.translation = { status: 'streaming', language: plan.targetLanguage, text: textSoFar };
            this.send({ type: 'translation.partial', segmentId: segment.id, language: plan.targetLanguage, text: textSoFar });
          },
        },
      );
      // The call was paid for even when its result is superseded.
      this.meter()?.addTranslation(
        this.deps.services.translator.model,
        reported,
        estimateTranslationUsage(segment.text, context.map((c) => c.text), result.text),
      );
      // Superseded (e.g. drain timeout already failed it): ignore the late result.
      if (!this.isTranslationOpen(segment)) return;
      const translationMs = Date.now() - startedAt;
      const pipelineMs = Math.max(0, Date.now() - this.startedAt.getTime() - segment.endMs);
      this.pipelineSamples.push(pipelineMs);
      this.deps.metrics?.pipeline(pipelineMs);
      this.deps.metrics?.translation(true);
      segment.translation = { status: 'done', language: plan.targetLanguage, text: result.text };
      this.noteTranslationOutcome('success');
      void this.deps.store.appendTranslation(this.id, segment.id, structuredClone(segment.translation));
      this.send({
        type: 'translation.final',
        segmentId: segment.id,
        language: plan.targetLanguage,
        text: result.text,
        translationMs,
        pipelineMs,
      });
    } catch (err) {
      // A failed or aborted call may still have been billed for its input.
      this.meter()?.addTranslation(this.deps.services.translator.model, reported, estimateTranslationUsage(segment.text, context.map((c) => c.text), ''));
      if (!this.isTranslationOpen(segment)) return;
      const error = toErrorInfo(err, 'TRANSLATION_FAILED', 'Translation failed.');
      this.failTranslation(segment, error);
      this.log.warn('translation failed', { segmentId: segment.id, code: error.code });
    }
  }

  /** Mark an open translation failed and tell the client. */
  protected failTranslation(segment: TranscriptSegment, error: ErrorInfo): void {
    const language = segment.translation?.language ?? this.config.targetLanguage;
    segment.translation = { status: 'failed', language, text: segment.translation?.text ?? null, error };
    void this.deps.store.appendTranslation(this.id, segment.id, structuredClone(segment.translation));
    this.deps.metrics?.translation(false);
    this.deps.metrics?.error(error.code);
    this.noteTranslationOutcome(error.code === 'TRANSLATION_REFUSED' ? 'neutral' : error.code === 'LLM_AUTH_FAILED' ? 'auth' : 'failure');
    this.send({ type: 'translation.failed', segmentId: segment.id, error });
  }

  /* ---- bookmarks (ARCHITECTURE §22.4) ---- */

  listBookmarks(): Bookmark[] {
    return this.bookmarks.list(this.id);
  }

  private get meetingOver(): boolean {
    return this.state === 'ended' || this.state === 'failed';
  }

  /** Final segments and the largest allowed `atMs`: audio received while the meeting runs, its duration afterwards. */
  private bookmarkTimeline(): Timeline {
    return { segments: this.segments, limitMs: this.meetingOver ? this.view().durationMs : this.audioMsReceived };
  }

  private announceBookmark(result: BookmarkResult): BookmarkResult {
    if (result.ok) this.send({ type: 'moment.added', moment: result.bookmark });
    return result;
  }

  /**
   * `moment.mark` and POST /bookmarks. Idempotent by `clientId`. Without `atMs` the default is the audio received minus
   * BOOKMARK_DEFAULT_LEAD_MS; after the meeting `atMs` is required. The answer is `moment.added` (also for a repeat).
   */
  markBookmark(input: { clientId: string; atMs?: number; note: string | null }): BookmarkResult {
    if (input.atMs === undefined && this.meetingOver) {
      return { ok: false, code: 'INVALID_MESSAGE', message: 'atMs is required after the meeting.' };
    }
    const atMs = input.atMs ?? Math.max(0, this.audioMsReceived - BOOKMARK_DEFAULT_LEAD_MS);
    return this.announceBookmark(this.bookmarks.create(this.id, this.bookmarkTimeline(), { clientId: input.clientId, atMs, note: input.note }));
  }

  updateBookmark(id: string, patch: { note?: string | null; atMs?: number }): BookmarkResult {
    return this.announceBookmark(this.bookmarks.update(this.id, id, this.bookmarkTimeline(), patch));
  }

  deleteBookmark(id: string): boolean {
    return this.bookmarks.delete(this.id, id);
  }

  /* ---- glossary (ARCHITECTURE §22.2) ---- */

  /** Called once by the manager after it validated `config.glossaryId`: the glossary as it is when the meeting starts. */
  setGlossary(glossary: Glossary | null): void {
    this.liveMatcher = matcherFor(glossary);
  }

  /** The matcher to use now: the start snapshot while the meeting runs, the stored version for notes after it. */
  private currentMatcher(): GlossaryMatcher | null {
    const id = this.config.glossaryId;
    if (id === undefined) return null;
    if (this.state === 'active' || this.state === 'detached') return this.liveMatcher;
    const stored = this.deps.glossaries?.get(id) ?? null;
    if (stored && stored.ownerId !== null && stored.ownerId !== this.ownerId) return null; // never use someone else's
    if (!stored) return this.state === 'ending' ? this.liveMatcher : null;
    if (this.storedMatcher?.updatedAt !== stored.updatedAt) this.storedMatcher = { updatedAt: stored.updatedAt, matcher: matcherFor(stored) };
    return this.storedMatcher.matcher;
  }

  /** Glossary entries found in `texts`, limited to `language`. Empty without a glossary or a match. */
  private glossaryHits(texts: readonly string[], language: LanguageCode): GlossaryHit[] {
    return this.currentMatcher()?.match(texts, language) ?? [];
  }

  /** Request fields of the translator for the sentence and its context: `{glossary}` only when something matched. */
  private glossaryFields(text: string, context: ReadonlyArray<{ text: string }>, target: LanguageCode): { glossary?: GlossaryHit[] } {
    const hits = this.glossaryHits([text, ...context.map((c) => c.text)], target);
    return hits.length > 0 ? { glossary: hits } : {};
  }

  /* ---- extra target languages (ARCHITECTURE §22.1): same segment, one job per language, always behind the primary ---- */

  private extraEntry(segment: TranscriptSegment, language: LanguageCode): SegmentTranslation | undefined {
    return segment.extraTranslations?.find((t) => t.language === language);
  }

  private setExtra(segment: TranscriptSegment, translation: SegmentTranslation): void {
    const list = segment.extraTranslations ?? (segment.extraTranslations = []);
    const at = list.findIndex((t) => t.language === translation.language);
    if (at >= 0) list[at] = translation;
    else list.push(translation);
  }

  private isExtraOpen(segment: TranscriptSegment, language: LanguageCode): boolean {
    const st = this.extraEntry(segment, language)?.status;
    return st === 'pending' || st === 'streaming';
  }

  private enqueueExtraTranslation(segment: TranscriptSegment, language: LanguageCode): void {
    this.queue.enqueue((signal) => this.runExtraTranslation(segment, language, signal), 'extra');
  }

  private async runExtraTranslation(segment: TranscriptSegment, language: LanguageCode, signal: AbortSignal): Promise<void> {
    if (!this.isExtraOpen(segment, language)) return;
    const startedAt = Date.now();
    let reported: NotesUsage | null = null;
    const context = this.contextFor(segment);
    const model = this.deps.services.translator.model;
    try {
      const result = await this.deps.services.translator.translate(
        { segmentId: segment.id, text: segment.text, sourceLanguage: segment.language, targetLanguage: language, context, ...this.glossaryFields(segment.text, context, language) },
        {
          signal,
          onUsage: (u) => void (reported = u),
          onPartial: (textSoFar) => {
            if (!this.isExtraOpen(segment, language) || textSoFar === '') return;
            this.setExtra(segment, { status: 'streaming', language, text: textSoFar });
            this.send({ type: 'translation.partial', segmentId: segment.id, language, text: textSoFar });
          },
        },
      );
      this.meter()?.addTranslation(model, reported, estimateTranslationUsage(segment.text, context.map((c) => c.text), result.text));
      if (!this.isExtraOpen(segment, language)) return;
      const translationMs = Date.now() - startedAt;
      const pipelineMs = Math.max(0, Date.now() - this.startedAt.getTime() - segment.endMs);
      this.deps.metrics?.translation(true);
      const done: SegmentTranslation = { status: 'done', language, text: result.text };
      this.setExtra(segment, done);
      void this.deps.store.appendExtraTranslation(this.id, segment.id, structuredClone(done));
      this.send({ type: 'translation.final', segmentId: segment.id, language, text: result.text, translationMs, pipelineMs });
    } catch (err) {
      this.meter()?.addTranslation(model, reported, estimateTranslationUsage(segment.text, context.map((c) => c.text), ''));
      if (!this.isExtraOpen(segment, language)) return;
      const error = toErrorInfo(err, 'TRANSLATION_FAILED', 'Translation failed.');
      this.failExtraTranslation(segment, language, error);
      this.log.warn('extra translation failed', { segmentId: segment.id, language, code: error.code });
    }
  }

  /** Mark an open extra translation failed and tell the client. It never touches the primary health counters. */
  private failExtraTranslation(segment: TranscriptSegment, language: LanguageCode, error: ErrorInfo): void {
    const failed: SegmentTranslation = { status: 'failed', language, text: this.extraEntry(segment, language)?.text ?? null, error };
    this.setExtra(segment, failed);
    void this.deps.store.appendExtraTranslation(this.id, segment.id, structuredClone(failed));
    this.deps.metrics?.translation(false);
    this.deps.metrics?.error(error.code);
    this.send({ type: 'translation.failed', segmentId: segment.id, error, language });
  }

  private noteTranslationOutcome(outcome: 'success' | 'failure' | 'auth' | 'neutral'): void {
    const before = this.translationHealth;
    if (outcome === 'success') {
      this.consecutiveTranslationFailures = 0;
      this.translationHealth = 'ok';
    } else if (outcome === 'auth') {
      this.consecutiveTranslationFailures = DOWN_AFTER_FAILURES;
      this.translationHealth = 'down';
    } else if (outcome === 'failure') {
      this.consecutiveTranslationFailures++;
      if (this.consecutiveTranslationFailures >= DOWN_AFTER_FAILURES) this.translationHealth = 'down';
      else if (this.consecutiveTranslationFailures >= DEGRADED_AFTER_FAILURES) this.translationHealth = 'degraded';
    }
    if (this.translationHealth !== before) this.sendStatus();
  }

  /** User clicked "retry" on a failed translation. `language` (v3) names an extra target language; absent = primary. */
  retryTranslation(segmentId: SegmentId, language?: LanguageCode): RetryResult {
    const segment = this.segmentsById.get(segmentId);
    if (this.state !== 'active') {
      return { ok: false, error: errorInfo('INVALID_STATE', 'Translations can only be retried while the session is running.') };
    }
    const tr = language === undefined ? segment?.translation : segment?.extraTranslations?.find((t) => t.language === language);
    if (!segment || !tr || tr.status !== 'failed') {
      return { ok: false, error: errorInfo('INVALID_STATE', 'Segment not found or its translation has not failed.') };
    }
    if (tr.error && !tr.error.retryable) {
      return { ok: false, error: errorInfo('INVALID_STATE', 'This translation failure is not retryable.') };
    }
    if (language === undefined) {
      segment.translation = { status: 'pending', language: tr.language, text: null };
      this.enqueueTranslation(segment);
    } else {
      this.setExtra(segment, { status: 'pending', language, text: null });
      this.enqueueExtraTranslation(segment, language);
    }
    return { ok: true };
  }

  /** Snapshot for exporters and REST. */
  view(forDisk = false): SessionView {
    const end = this.endedAt ?? new Date();
    const durationMs =
      this.restoredDurationMs !== null && this.endedAt === null
        ? this.restoredDurationMs
        : Math.max(0, end.getTime() - this.startedAt.getTime());
    return {
      sessionId: this.id,
      state: this.state,
      config: this.config,
      startedAt: this.startedAt.toISOString(),
      endedAt: this.endedAt ? this.endedAt.toISOString() : null,
      endReason: this.endReason,
      durationMs,
      segments: structuredClone(this.segments),
      notes: this.notes.info(forDisk),
      liveNotes: this.notes.liveNotes(),
      finalNotes: this.notes.finalNotes(forDisk),
      ...(this.ownerId ? { ownerId: this.ownerId } : {}),
      ...(this.consent ? { consent: this.consent } : {}),
      speakers: this.speakers.list(),
      speakersRevision: this.speakers.revision,
      ...(this.notes.generatedRevision !== null ? { notesSpeakersRevision: this.notes.generatedRevision } : {}),
    };
  }

  /** The store could not write for this session: warn the client once; the end flow rewrites everything. */
  notifyStorageFailure(): void {
    if (this.storageWarned) return;
    this.storageWarned = true;
    this.send({
      type: 'error',
      fatal: false,
      error: errorInfo('STORAGE_FAILED', 'Saving to disk failed. Download the transcript now.', true),
    });
  }

  /* ------------------------------------------------------------------ */
  /* Ending (ARCHITECTURE §9.3)                                          */
  /* ------------------------------------------------------------------ */

  get hasEnded(): boolean {
    return this.state === 'ended' || this.state === 'failed';
  }

  /**
   * Drain and persist the session, then announce `session.ended` and start the final notes (in the background).
   * Idempotent: later calls return the same promise. Resolves after `session.ended` was sent.
   */
  end(reason: EndReason): Promise<void> {
    if (this.endPromise) return this.endPromise;
    if (this.hasEnded) return Promise.resolve();
    this.endPromise = this.doEnd(reason).catch((err: unknown) => {
      this.log.error('ending the session failed', { err });
      this.state = 'ended';
      this.endedAt ??= new Date();
    });
    return this.endPromise;
  }

  private async doEnd(reason: EndReason): Promise<void> {
    clearTimeout(this.graceTimer);
    clearTimeout(this.maxDurationTimer);
    this.state = 'ending';
    this.endReason = reason;
    this.liveScheduler?.stop(); // an update already in flight is not aborted
    this.sendStatus();

    // 1. Flush the STT stream (its last finals still arrive through the normal handlers).
    await this.closeStream();

    // 2. Let in-flight translations finish; fail the leftovers. Only the primaries get the full budget; the extras get a
    // short grace after them, so a slow extra never delays the end of the meeting (and with it the notes) by seconds.
    const primariesDone = await this.queue.drain(this.deps.timeouts?.translationDrainMs ?? TRANSLATION_DRAIN_TIMEOUT_MS, 'primary');
    const allDone = primariesDone && (await this.queue.drain(this.deps.timeouts?.extraDrainMs ?? EXTRA_DRAIN_GRACE_MS));
    if (!allDone) {
      for (const segment of this.segments) {
        if (this.isTranslationOpen(segment)) {
          this.failTranslation(segment, errorInfo('TRANSLATION_TIMEOUT', 'Translation did not finish before the meeting ended.', true));
        }
        for (const extra of segment.extraTranslations ?? []) {
          if (this.isExtraOpen(segment, extra.language)) {
            this.failExtraTranslation(segment, extra.language, errorInfo('TRANSLATION_TIMEOUT', 'Translation did not finish before the meeting ended.', true));
          }
        }
      }
      this.queue.abortAll();
    }
    this.partial = null;
    this.cancelDraft();

    // Segments still waiting for page data are decided with what arrived (§16.5).
    this.resolvePlatformPending(true);

    // 3. Persist transcript + record, then announce.
    this.endedAt = new Date();
    this.state = 'ended';
    const startNotes = this.notes.prepareEnd(reason === 'server_shutdown');
    // The final notes wait for the speaker pass (§17.13); the client sees notes.speakerPass = 'running' meanwhile.
    const speakerPass = startNotes && this.audio !== null && this.audio.state === 'recording';
    if (speakerPass) this.notes.beginSpeakerPass();
    else if (this.audio) {
      this.deps.metrics?.postDiarization?.('skipped');
      this.dropAudio();
    }
    try {
      await this.persistFinal();
      this.logStats(reason);
      this.send({
        type: 'session.ended',
        sessionId: this.id,
        endedAt: this.endedAt.toISOString(),
        durationMs: Math.max(0, this.endedAt.getTime() - this.startedAt.getTime()),
        segmentCount: this.segments.length,
        reason,
        downloads: downloadsFor(this.id),
        notes: this.notes.info(),
      });
      this.onTerminal?.(this);
    } catch (err) {
      // Never leave the pass "running" or the audio on disk behind an unexpected error.
      if (speakerPass) {
        this.notes.endSpeakerPass();
        this.deps.metrics?.postDiarization?.('skipped');
        this.dropAudio();
      }
      throw err;
    }

    // 4. Final notes run in the background; the client gets notes.ready / notes.status. With the speaker pass they
    // start only after it (applied, failed or timed out).
    // Meeting-page names (§16.5) are settled right before them, after the speaker pass.
    if (speakerPass) {
      this.afterEnd = this.runSpeakerPass()
        .catch((err: unknown) => this.log.warn('speaker pass failed unexpectedly, live speakers are kept', { error: err instanceof Error ? err.name : 'unknown' }))
        .then(() => (this.disposed ? undefined : this.applyPlatformNames(true)))
        .catch((err: unknown) => this.log.warn('meeting page names failed', { error: err instanceof Error ? err.name : 'unknown' }))
        .finally(() => {
          this.notes.endSpeakerPass();
          if (!this.disposed) this.notes.start();
        })
        .catch((err: unknown) => this.log.error('final notes did not start', { error: err instanceof Error ? err.name : 'unknown' }));
    } else if (startNotes && this.platform.hasData) {
      this.afterEnd = this.applyPlatformNames(true)
        .catch((err: unknown) => this.log.warn('meeting page names failed', { error: err instanceof Error ? err.name : 'unknown' }))
        .finally(() => {
          if (!this.disposed) this.notes.start();
        })
        .catch((err: unknown) => this.log.error('final notes did not start', { error: err instanceof Error ? err.name : 'unknown' }));
    } else if (startNotes) this.notes.start();
  }

  /* ------------------------------------------------------------------ */
  /* Meeting platform speakers (ARCHITECTURE §16.5)                      */
  /* ------------------------------------------------------------------ */

  private get acceptsMeetingEvents(): boolean {
    return this.state === 'active' || this.state === 'detached' || this.state === 'ending';
  }

  /**
   * Name a participant's speaker gets: the page name; for the own tile (`isSelf`, whatever its label: "You", "Me",
   * "Du", "Vous" ...) the account name, or without one the page name when it is a real name (not a self label).
   * Null = none.
   */
  private participantName(p: Participant | undefined): string | null {
    if (!p) return null;
    const pageName = p.name !== null && !isSelfTile(p.name) ? p.name : null;
    if (p.isSelf) return this.ownerName?.trim() || pageName;
    return pageName;
  }

  /** Key that identifies a participant across id changes: the page name, or one key for the own tile. Null = none. */
  private participantKey(p: Participant | undefined): { pageKey: string; unique: boolean } | undefined {
    if (!p) return undefined;
    if (p.isSelf) return { pageKey: '\u0000self', unique: true };
    if (p.name === null || isSelfTile(p.name)) return undefined;
    return { pageKey: pageNameKey(p.name), unique: !this.platform.nameIsShared(p.pid, p.name) };
  }

  /**
   * `meeting.participants` (v3): full roster replace. Bound speakers follow renames on the page (never a manual name).
   * The roster never moves the data horizon (§16.5).
   */
  onMeetingParticipants(message: MeetingParticipantsMessage): void {
    if (!this.acceptsMeetingEvents) return;
    // A roster stamped far ahead of the audio: its `at` only closes the intervals of those who left, at the audio clock.
    if (message.at > this.audioMsReceived + MEETING_EDGE_MAX_AHEAD_MS) message = { ...message, at: this.audioMsReceived };
    this.platform.setParticipants(message);
    let changed = false;
    for (const [pid, id] of this.speakers.platformBound()) {
      const p = this.platform.participant(pid);
      const key = this.participantKey(p);
      if (key) this.speakers.setPlatformPageKey(id, key.pageKey);
      const name = this.participantName(p);
      if (name !== null && this.speakers.autoName(id, name, 'platform')) changed = true;
      if (p?.isSelf === true && this.speakers.markLocalUser(id)) changed = true;
    }
    if (changed) this.announceSpeakers();
    this.resolvePlatformPending(false);
  }

  /** `meeting.speaking` (v3): speaking indicator edges on the session timeline. */
  onMeetingSpeaking(message: MeetingSpeakingMessage): void {
    if (!this.acceptsMeetingEvents) return;
    // Edges stamped far ahead of the received audio are bogus (clock or tab mix-up). A start is dropped; a stop is
    // clamped to the audio clock (dropping it would leave the interval open forever) and does not move the horizon.
    const now = this.audioMsReceived;
    const limit = now + MEETING_EDGE_MAX_AHEAD_MS;
    const events: TimelineEdge[] = [];
    for (const e of message.events) {
      if (e.at <= limit) events.push(e);
      else if (!e.speaking) events.push({ pid: e.pid, speaking: false, at: now, horizon: false });
    }
    this.platform.addEdges(message.platform, events);
    this.resolvePlatformPending(false);
  }

  /** True once the audio clock is PAGE_QUIET_MS past the page-time end of a segment: all its page data has arrived. */
  private platformDeadlinePassed(endMs: number): boolean {
    return this.audioMsReceived - PAGE_QUIET_MS >= endMs + this.deps.config.speakerNameOffsetMs;
  }

  /** Owner of [startMs, endMs] from the page data (§16.5); null without meeting messages. */
  private platformDecision(startMs: number, endMs: number): OwnerResult | null {
    if (!this.platform.hasData) return null;
    // Quiet page = no change: the data reaches up to now minus PAGE_QUIET_MS even without new edges.
    this.platform.advanceHorizon(this.audioMsReceived - PAGE_QUIET_MS);
    return this.platform.owner(startMs, endMs, this.deps.config.speakerNameOffsetMs);
  }

  /**
   * The speaker of a meeting participant (current or recently left), created and announced on first use; the own
   * tile's speaker gets the local-user flag. Null at the speaker cap.
   */
  private participantSpeaker(pid: string): SpeakerId | null {
    const p = this.platform.known(pid);
    const bound = this.speakers.platformSpeaker(pid, this.participantName(p), this.participantKey(p));
    if (!bound) return null;
    let changed = bound.created;
    if (p?.isSelf === true && this.speakers.markLocalUser(bound.id)) changed = true;
    if (bound.created) this.log.debug('platform speaker created', { speakerId: bound.id, speakers: this.speakers.size });
    if (changed) this.announceSpeakers();
    return bound.id;
  }

  /**
   * Speaker shown for a final whose page data is not complete yet. Lookup only for voice separation (no new speaker
   * from the label, no evidence): the participant whose page intervals, up to the data horizon, already cover it;
   * otherwise the speaker its label is bound to already (or the existing Me / Others speaker); otherwise none.
   */
  private provisionalSpeaker(startMs: number, endMs: number, streamIndex: number, label: string | undefined, source: SegmentSource): SpeakerId | undefined {
    const guess = this.platform.owner(startMs, endMs, this.deps.config.speakerNameOffsetMs, { provisional: true });
    if (guess.kind === 'owner') {
      const id = this.participantSpeaker(guess.pid);
      if (id !== null) return id;
    }
    if (this.config.diarization === true) return label !== undefined ? (this.speakers.lookup(streamIndex, label) ?? undefined) : undefined;
    if (this.channelSpeakersActive) {
      const which = channelFor(source);
      return which ? (this.speakers.channelSpeakerOf(which) ?? undefined) : undefined;
    }
    return undefined;
  }

  /**
   * Decide the segments that waited for page data (§16.5). An owner is final at once: the segment moves to that
   * participant's speaker. `none` is final only once the page data surely arrived (the audio clock is PAGE_QUIET_MS
   * past the segment's page-time end) or at the end of the meeting (`final`); before that the segment keeps waiting,
   * as a late edge may still name its owner.
   */
  private resolvePlatformPending(final: boolean): void {
    if (this.platformPending.length === 0) return;
    this.lastPendingCheckMs = this.audioMsReceived;
    this.platform.advanceHorizon(final ? this.audioMsReceived + PAGE_QUIET_MS : this.audioMsReceived - PAGE_QUIET_MS);
    const still: PlatformPending[] = [];
    for (const entry of this.platformPending) if (!this.settlePlatformPending(entry, final)) still.push(entry);
    this.platformPending = still;
  }

  /**
   * One waiting segment: returns false while it stays undecided. Decided as an owner: the participant's speaker.
   * Decided as `none` (or `force`d with incomplete data): the voice-separation path of a normal final runs now
   * (binding, backfill, local-user evidence). A changed speaker is upserted and re-sent as `transcript.final` (v3
   * sockets only, like the backfill), after any `speakers.update` that announces it.
   */
  private settlePlatformPending(entry: PlatformPending, force: boolean): boolean {
    const segment = this.segmentsById.get(entry.id);
    if (!segment) return true;
    const result = this.platform.owner(segment.startMs, segment.endMs, this.deps.config.speakerNameOffsetMs);
    let speakerId: SpeakerId | undefined;
    let fromPage = false;
    if (result.kind === 'owner') {
      const id = this.participantSpeaker(result.pid);
      if (id !== null) {
        speakerId = id;
        fromPage = true;
      }
    }
    if (!fromPage) {
      if (!force && !this.platformDeadlinePassed(segment.endMs)) return false;
      speakerId = this.diarizationSpeaker(entry.streamIndex, entry.label, Math.max(0, segment.endMs - segment.startMs), segment.source, segment.startMs);
    }
    if (speakerId !== segment.speakerId) {
      if (speakerId !== undefined) segment.speakerId = speakerId;
      else delete segment.speakerId;
      this.send({ type: 'transcript.final', segment: structuredClone(segment) }, { v3Only: true });
      void this.deps.store.appendSegment(this.id, structuredClone(segment));
    }
    if (speakerId !== undefined) this.segmentAttributed(segment, 'backfill');
    else if (!fromPage && this.config.diarization === true && entry.label !== undefined) {
      this.pendingBackfill.remember(entry.streamIndex, entry.label, segment.id, segment.endMs);
    }
    return true;
  }

  /**
   * Name diarization speakers that the platform attribution did not cover (`proposeSpeakerNames`, §16.3): live every
   * NAME_MAPPER_EVERY finals (names only), and once at the end before the notes, where a diarization speaker whose
   * name is the name of a participant's speaker is merged into it (one person, one speaker in the notes). Manual
   * names are never touched. A no-op without platform data or diarization.
   */
  private async applyPlatformNames(final: boolean): Promise<void> {
    if (!this.platform.hasData || this.config.diarization !== true) return;
    const all = this.speakers.list();
    const fixed = this.speakers.platformSpeakerIds();
    const roots = all.filter((s) => s.mergedInto === null && !fixed.has(s.id) && s.origin !== 'channel');
    if (roots.length === 0) return;
    const index = speakerIndex(all);
    const rootIds = new Set(roots.map((r) => r.id));
    const speech = [];
    for (const seg of this.segments) {
      const root = seg.speakerId !== undefined ? index.root(seg.speakerId) : undefined;
      if (root !== undefined && rootIds.has(root)) speech.push({ speakerId: root, startMs: seg.startMs, endMs: seg.endMs });
    }
    if (speech.length === 0) return;
    // Current participants and those who left (their intervals still say who spoke when).
    const names = new Map<string, string | null>();
    const nameOf = (pid: string): string | null => {
      if (!names.has(pid)) names.set(pid, this.participantName(this.platform.known(pid)));
      return names.get(pid)!;
    };
    const platform = this.platform.intervals(this.audioMsReceived, 0).flatMap((iv) => {
      const name = nameOf(iv.pid);
      return name === null ? [] : [{ name, startMs: iv.startMs, endMs: iv.endMs }];
    });
    const inputs: SpeakerInput[] = roots.map((r) => ({
      id: r.id,
      name: r.displayName ?? r.label,
      origin: r.origin === 'manual' ? 'manual' : r.origin === 'platform' ? 'platform' : 'auto',
    }));
    const cfg = this.deps.config;
    const proposals = proposeSpeakerNames(inputs, speech, platform, {
      minShare: cfg.speakerNameMinShare,
      minOverlapMs: cfg.speakerNameMinOverlapMs,
      offsetMs: cfg.speakerNameOffsetMs,
      selfName: this.ownerName,
      micSpeakerId: roots.find((r) => r.isLocalUser === true)?.id ?? null,
    });
    // At the end also proposals equal to the current name count: the speaker may join that participant's speaker.
    const finalProposals = final
      ? proposeSpeakerNames(inputs.map((i) => ({ ...i, name: `\u0000${i.id}` })), speech, platform, {
          minShare: cfg.speakerNameMinShare,
          minOverlapMs: cfg.speakerNameMinOverlapMs,
          offsetMs: cfg.speakerNameOffsetMs,
          selfName: this.ownerName,
          micSpeakerId: null,
        })
      : [];
    let changed = false;
    let merged = 0;
    // Participant name (as the page shows it, even when the user renamed the speaker) -> that participant's speaker.
    const byName = new Map<string, SpeakerId>();
    for (const [pid, id] of this.speakers.platformBound()) {
      const name = this.participantName(this.platform.known(pid));
      if (name !== null && this.speakers.get(id)?.mergedInto === null && !byName.has(name)) byName.set(name, id);
    }
    for (const p of finalProposals) {
      const target = byName.get(p.name);
      const current = this.speakers.get(p.speakerId);
      if (target === undefined || !current || current.origin === 'manual') continue;
      if (this.speakers.merge([p.speakerId], target).ok) {
        merged++;
        changed = true;
      }
    }
    for (const p of proposals) {
      if (this.speakers.get(p.speakerId)?.mergedInto !== null) continue;
      if (this.speakers.autoName(p.speakerId, p.name, 'platform')) changed = true;
    }
    if (!changed) return;
    this.log.debug('speakers named from the meeting page', { proposals: proposals.length, merged });
    if (this.hasEnded) await this.speakersChanged();
    else this.announceSpeakers();
  }

  /* ------------------------------------------------------------------ */
  /* Post-meeting speaker pass (ARCHITECTURE §17.13)                     */
  /* ------------------------------------------------------------------ */

  /** Limit of one speaker pass: POST_DIARIZATION_TIMEOUT_MS + half the audio length (upload + provider time). */
  /** min(POST_DIARIZATION_TIMEOUT_MS + audio / 2, POST_DIARIZATION_MAX_TIMEOUT_MS): the notes never wait longer. */
  private speakerPassLimitMs(audioMs: number): number {
    const cfg = this.deps.config;
    return Math.min(cfg.postDiarizationTimeoutMs + Math.round(audioMs / 2), cfg.postDiarizationMaxTimeoutMs ?? 240_000);
  }

  /**
   * Send the kept audio to the file transcription, re-attribute the segments and delete the audio. Never rejects:
   * on any error or timeout the live attribution stays and the notes go ahead. The audio file is deleted once the
   * provider call has settled (a timed-out call keeps running in the background until its own cleanup is done).
   */
  private async runSpeakerPass(): Promise<void> {
    const recorder = this.audio;
    const diarizer = this.deps.services.postDiarizer;
    this.audio = null;
    if (!recorder || !diarizer) return;
    const startedAt = Date.now();
    // One deadline for everything the notes wait on (closing the file included).
    const limitMs = this.speakerPassLimitMs(recorder.audioMs);
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), limitMs);
      timer.unref();
    });
    const finishing = recorder.finish();
    const finished = await Promise.race([finishing, timedOut]);
    if (finished === 'timeout' || !finished || this.disposed) {
      clearTimeout(timer);
      this.deps.metrics?.postDiarization?.(finished === 'timeout' ? 'failed' : 'skipped');
      if (finished === 'timeout') this.log.warn('speaker pass timed out, live speakers are kept', { limitMs });
      // Delete now: a close that never completes must not keep the audio on disk.
      this.audioCleanup = recorder.discard();
      return;
    }
    const recording = finished;
    const ctrl = new AbortController();
    this.speakerPassAbort = ctrl;
    // The local file goes as soon as the provider holds the audio (upload done), on timeout / abort, or when the call
    // is over, whichever comes first.
    let discarded: Promise<void> | null = null;
    const discard = (): Promise<void> => (discarded ??= recorder.discard());
    const call = diarizer.diarize(
      { audioPath: recording.path, audioMs: Math.round(recording.audioMs), languageHints: this.languageHints(), clientReferenceId: this.id },
      { signal: ctrl.signal, onUploaded: () => void (this.audioCleanup = discard()) },
    );
    this.audioCleanup = call.then(discard, discard);
    this.speakerPassDiscard = discard;
    try {
      const outcome = await Promise.race([call, timedOut]);
      if (outcome === 'timeout') {
        ctrl.abort(new Error('speaker pass timed out'));
        this.audioCleanup = discard();
        this.deps.metrics?.postDiarization?.('failed');
        this.log.warn('speaker pass timed out, live speakers are kept', { limitMs, audioMs: Math.round(recording.audioMs) });
        return;
      }
      this.meter()?.addPostStt(diarizer.model, outcome.audioMs ?? recording.audioMs);
      if (this.disposed) return;
      const stats = this.applyReattribution(outcome.tokens);
      this.deps.metrics?.postDiarization?.('ok');
      this.log.info('speaker pass done', { ...stats, tokens: outcome.tokens.length, ms: Date.now() - startedAt });
    } catch (err) {
      const info = toErrorInfo(err, 'STT_UNAVAILABLE', 'Speaker pass failed.');
      this.deps.metrics?.postDiarization?.('failed');
      if (!this.disposed) this.log.warn('speaker pass failed, live speakers are kept', { code: info.code, retryable: info.retryable });
    } finally {
      clearTimeout(timer);
      this.speakerPassAbort = null;
      this.speakerPassDiscard = null;
    }
  }

  /** Language hints of the session's STT (same for the live stream and the speaker pass). */
  private languageHints(): LanguageCode[] {
    return this.config.bidirectional ? [this.config.sourceLanguage, this.config.targetLanguage] : [this.config.sourceLanguage];
  }

  /**
   * Apply the file transcription's speaker labels (pure plan in `speakers/reattribute.ts`), synchronously:
   * self-introduction names are cleared, clusters reuse or allocate speakers, unpaired live speakers are merged into
   * their best cluster, segments get their cluster's speaker, self-introductions are detected again. Then, in one
   * block: speakers.json + speakers.update, each changed segment upserted and re-sent as `transcript.final` (v3
   * sockets only, like the backfill). The transcripts are re-rendered by the notes status commit that follows.
   */
  private applyReattribution(tokens: Parameters<typeof planReattribution>[0]['tokens']): Record<string, number> {
    const before = this.speakers.list().filter((s) => s.mergedInto === null && s.origin !== 'channel').length;
    const plan = planReattribution({ segments: this.segments, speakers: this.speakers.list(), tokens, fixedSpeakerIds: this.speakers.platformSpeakerIds() });
    if (plan.clusters.length === 0) return { clusters: 0, liveSpeakers: before, changedSegments: 0 };
    const revision = this.speakers.revision;
    this.speakers.clearSelfIntroNames();
    const idOf = new Map<string, SpeakerId>();
    let created = 0;
    for (const cluster of plan.clusters) {
      const id = cluster.reuse ?? this.speakers.allocateSpeaker()?.id;
      if (id === undefined) continue;
      if (cluster.reuse === null) created++;
      idOf.set(cluster.label, id);
    }
    let merged = 0;
    let kept = 0;
    for (const m of plan.merges) {
      const target = idOf.get(m.label);
      if (target === undefined || this.speakers.root(m.from) === this.speakers.root(target)) continue;
      // Two named people are never folded into one: a speaker the user (or the meeting page) named stays its own
      // speaker when the target has a name too; its segments may still move.
      const from = this.speakers.get(this.speakers.root(m.from) ?? m.from);
      const into = this.speakers.get(this.speakers.root(target) ?? target);
      if (from && into && (from.origin === 'manual' || from.origin === 'platform') && from.displayName !== null && into.displayName !== null) {
        kept++;
        continue;
      }
      if (this.speakers.merge([m.from], target).ok) merged++;
    }
    const changed: TranscriptSegment[] = [];
    for (const segment of this.segments) {
      const label = plan.segmentLabels.get(segment.id);
      const id = label === undefined ? undefined : idOf.get(label);
      if (id === undefined) continue;
      if (segment.speakerId !== undefined && this.speakers.root(segment.speakerId) === this.speakers.root(id)) continue;
      segment.speakerId = id;
      changed.push(segment);
    }
    if (this.deps.config.autoSpeakerNames !== false) {
      for (const segment of this.segments) {
        if (segment.speakerId === undefined) continue;
        const intro = detectSelfIntroduction(segment.text, segment.language ?? '');
        if (intro) this.speakers.selfIntroName(segment.speakerId, intro.name);
      }
    }
    if (this.speakers.revision !== revision || changed.length > 0) {
      void this.deps.store.writeSpeakers(this.id, this.speakers.toFile());
      this.sendSpeakers();
      for (const segment of changed) {
        void this.deps.store.appendSegment(this.id, structuredClone(segment));
        this.send({ type: 'transcript.final', segment: structuredClone(segment) }, { v3Only: true });
      }
    }
    const after = this.speakers.list().filter((s) => s.mergedInto === null && s.origin !== 'channel').length;
    return { clusters: plan.clusters.length, liveSpeakers: before, speakers: after, created, merged, kept, changedSegments: changed.length };
  }

  private async closeStream(): Promise<void> {
    const supervisor = this.supervisor;
    if (!supervisor) return;
    try {
      await supervisor.end(this.deps.timeouts?.sttEndMs ?? STT_END_TIMEOUT_MS);
    } catch (err) {
      this.log.warn('stt stream end failed', { err });
      supervisor.abort();
    }
  }

  /** Write the segment log (if earlier writes failed), transcripts and session.json; waits for the disk. */
  private async persistFinal(): Promise<void> {
    const store = this.deps.store;
    await store.flush(this.id);
    if (store.isDirty(this.id)) {
      await store.rewriteSegments(this.id, this.view(true).segments);
      if (this.speakers.size > 0) await store.writeSpeakers(this.id, this.speakers.toFile()); // an earlier write may have failed
    }
    // No await between rendering and enqueueing: a rename that lands while we wait on the disk is rendered by its own
    // write, which is queued behind these and therefore wins (ARCHITECTURE §17.5, write race fix).
    const view = this.view(true);
    void store.writeTranscripts(this.id, renderTranscriptMarkdown(view), renderTranscriptText(view));
    void store.writeRecord(view);
    await store.flush(this.id);
    if (store.isDirty(this.id)) this.notifyStorageFailure();
  }

  private logStats(reason: EndReason): void {
    const sorted = [...this.pipelineSamples].sort((a, b) => a - b);
    const pick = (q: number): number | null => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)]! : null);
    const usage = this.meter()?.totals();
    this.log.info('session ended', {
      reason,
      ...(usage ? { sttAudioMs: Math.round(usage.sttAudioMs), translationTokens: usage.translationTokens, costUsd: usage.costUsd } : {}),
      segments: this.segments.length,
      durationMs: this.endedAt ? this.endedAt.getTime() - this.startedAt.getTime() : 0,
      pipelineMsP50: pick(0.5),
      pipelineMsP95: pick(0.95),
      liveNotesCalls: this.notesUsage.liveCalls,
      notesUsage: { inputTokens: this.notesUsage.inputTokens, outputTokens: this.notesUsage.outputTokens },
    });
  }

  /* ------------------------------------------------------------------ */
  /* Notes                                                               */
  /* ------------------------------------------------------------------ */

  /** POST /notes: regenerate the primary notes (and re-translate the others). */
  regenerateNotes(): RegenerateResult {
    if (!this.hasEnded) return 'invalid_state';
    return this.notes.regenerate();
  }

  /** POST /notes/:lang: translate on demand. */
  requestNotesLanguage(language: LanguageCode): LanguageRequestResult {
    if (!this.hasEnded) return 'invalid_state';
    return this.notes.requestLanguage(language);
  }

  /** Resolves when no notes are being generated (tests, shutdown). */
  async settled(): Promise<void> {
    await this.endPromise;
    await this.afterEnd;
    await this.audioCleanup;
    await this.liveScheduler?.settled();
    await this.notes.settled();
  }

  /** notes.json + notes.md + transcripts + session.json (after every final-notes state change). */
  private async persistNotes(): Promise<void> {
    const store = this.deps.store;
    // Everything is rendered and enqueued in one synchronous block (write race fix).
    const view = this.view(true);
    const selection = selectNotes(view, 'all');
    void store.writeNotes(this.id, { live: view.liveNotes, final: view.finalNotes, ...notesRev(view) }, selection ? renderNotesDocument(view, selection) : null);
    void store.writeTranscripts(this.id, renderTranscriptMarkdown(view), renderTranscriptText(view));
    void store.writeRecord(view);
    await store.flush(this.id);
  }

  /** notes.json only (a live draft changed). */
  private async persistLiveNotes(): Promise<void> {
    const view = this.view(true);
    void this.deps.store.writeNotes(this.id, { live: view.liveNotes, final: view.finalNotes, ...notesRev(view) });
    await this.deps.store.flush(this.id);
  }

  /* ------------------------------------------------------------------ */
  /* Speakers (ARCHITECTURE §17.5)                                       */
  /* ------------------------------------------------------------------ */

  /** Persist the registry (rendered right now) and tell the client, synchronously: used while speech is flowing. */
  private announceSpeakers(): void {
    void this.deps.store.writeSpeakers(this.id, this.speakers.toFile());
    this.sendSpeakers();
  }

  private sendSpeakers(): void {
    this.send({ type: 'speakers.update', sessionId: this.id, speakers: this.speakers.list() });
  }

  /** True when a ready or pending final variant was generated from an older speakers revision (ARCHITECTURE §17). */
  private get notesStale(): boolean {
    return this.notes.isStale(this.speakers.revision);
  }

  /**
   * After a REST change, in order: speakers.json written (awaited), speakers.update pushed, and for an ended
   * session the transcripts and notes.md re-rendered and written (awaited). Never rejects: a failed write is the
   * store's STORAGE_FAILED warning path.
   */
  private async speakersChanged(): Promise<void> {
    const store = this.deps.store;
    await store.writeSpeakers(this.id, this.speakers.toFile());
    this.sendSpeakers();
    if (!this.hasEnded) return;
    const view = this.view(true);
    const selection = selectNotes(view, 'all');
    const writes = [store.writeTranscripts(this.id, renderTranscriptMarkdown(view), renderTranscriptText(view))];
    if (selection) {
      writes.push(store.writeNotes(this.id, { live: view.liveNotes, final: view.finalNotes, ...notesRev(view) }, renderNotesDocument(view, selection)));
    }
    await Promise.all(writes);
  }

  private async finishSpeakerChange(changed: boolean): Promise<SpeakerChangeResult> {
    if (changed) await this.speakersChanged();
    return { ok: true, changed, speakers: this.speakers.list(), notesStale: this.notesStale };
  }

  /** PATCH /speakers/:id. A string sets a manual name, null resets to the automatic one. */
  async renameSpeaker(id: SpeakerId, name: string | null): Promise<SpeakerChangeResult> {
    const result = this.speakers.rename(id, name);
    if (!result.ok) return result;
    this.log.info('speaker renamed', { speakerId: id });
    // A reset on a participant's speaker goes back to the name the meeting page shows (§16.5).
    if (name === null) {
      // A current participant first (an id change leaves the old pid bound too), else one who left.
      const pids = this.speakers.platformBound().filter(([, sid]) => sid === id).map(([pid]) => pid);
      const pid = pids.find((p) => this.platform.participant(p) !== undefined) ?? pids.at(-1);
      const pageName = pid !== undefined ? this.participantName(this.platform.known(pid)) : null;
      if (pageName !== null && this.speakers.autoName(id, pageName, 'platform')) return this.finishSpeakerChange(true);
    }
    return this.finishSpeakerChange(result.changed);
  }

  /** POST /speakers/merge. Permanent. */
  async mergeSpeakers(from: readonly SpeakerId[], into: SpeakerId): Promise<SpeakerChangeResult> {
    const result = this.speakers.merge(from, into);
    if (!result.ok) return result;
    this.log.info('speakers merged', { into, count: new Set(from).size });
    return this.finishSpeakerChange(result.changed);
  }

  /**
   * Automatic naming (meeting page names, channel hints). Never overwrites a manual name, also not when it races with
   * a rename: both go through the registry, which decides by origin. Persists and announces without waiting.
   */
  autoNameSpeaker(id: SpeakerId, name: string, origin: Extract<SpeakerOrigin, 'platform' | 'channel'>): boolean {
    const changed = this.speakers.autoName(id, name, origin);
    if (changed) this.announceSpeakers();
    return changed;
  }

  /**
   * Single entry point of automatic naming from self-introductions (ARCHITECTURE §17.12). Call it whenever a final
   * segment has (or newly gets) a speakerId, e.g. also when a late backfill assigns one. Synchronous, no I/O besides
   * the same persist + speakers.update as any automatic change; a no-op without diarization, flag or speaker.
   */
  onSegmentSpeakerAssigned(segment: Pick<TranscriptSegment, 'text' | 'language' | 'speakerId'>): boolean {
    const speakerId = segment.speakerId;
    if (this.deps.config.autoSpeakerNames === false || this.config.diarization !== true || speakerId == null) return false;
    const intro = detectSelfIntroduction(segment.text, segment.language ?? '');
    if (!intro || !this.speakers.selfIntroName(speakerId, intro.name)) return false;
    this.log.debug('speaker named from self-introduction', { speakerId });
    if (this.hasEnded) void this.speakersChanged();
    else this.announceSpeakers();
    return true;
  }

  /** Number of translations still queued or running (tests / drain). */
  get pendingTranslations(): number {
    return this.queue.pending;
  }

  /** Pipeline latency samples (ms) of completed translations. */
  get pipelineLatencies(): readonly number[] {
    return this.pipelineSamples;
  }
}

/** The optional notes.json field carrying the speakers revision of the final notes. */
function notesRev(view: SessionView): { speakersRevision?: number } {
  return view.notesSpeakersRevision !== undefined ? { speakersRevision: view.notesSpeakersRevision } : {};
}

function storedBaseOrigin(sp: Speaker & { baseOrigin?: unknown }): BaseOrigin {
  if (sp.baseOrigin === 'diarization' || sp.baseOrigin === 'channel' || sp.baseOrigin === 'platform') return sp.baseOrigin;
  return sp.origin === 'channel' ? 'channel' : 'diarization';
}

/** The registry of a session rebuilt from disk (the store hands over the full state; a bare view gets a best-effort one). */
function restoreRegistry(view: SessionView, log: Logger): SpeakerRegistry {
  const file =
    view.speakerState ??
    ({
      version: 1,
      revision: view.speakersRevision,
      // A stored speaker keeps its base origin; a bare public one falls back by origin (a name-mapped `platform` name
      // on a diarization speaker must not turn it into a fixed participant speaker).
      speakers: view.speakers.map((sp) => ({ ...sp, baseOrigin: storedBaseOrigin(sp) })),
      bindings: {},
    } satisfies SpeakersFile);
  return SpeakerRegistry.fromFile(file, [], { log });
}
