/**
 * P01 — Voice Translation Meeting Assistant: shared contract
 * (protocol v3 "Speakers", backward compatible with v2 "Smart meeting notes").
 *
 * OWNER: architect. Types only (plus a few small constant arrays/objects).
 * No runtime logic. Every role imports from "@p01/shared".
 * Changing anything here requires a message to architect + team-lead first
 * (see docs/ARCHITECTURE.md, sections 6, 12 and 15).
 *
 * v3 additions are additive: optional fields on existing types, new types, and the
 * ServerMessageV3 / ClientMessageV3 unions. The v2 unions (ServerMessage, ClientMessage)
 * are deliberately unchanged (ARCHITECTURE §17.2, deviation D2).
 *
 * Sections:
 *   1. Protocol constants
 *   2. Languages
 *   3. Audio format
 *   4. Error codes
 *   5. Domain model (session, segments, translations, meeting notes)
 *   6. WebSocket messages: client -> server
 *   7. WebSocket messages: server -> client
 *   8. REST request/response types
 *   9. Internal provider interfaces (backend <-> speech)
 *  10. Mock mode / fault injection
 */

/* ------------------------------------------------------------------ */
/* 1. Protocol constants                                               */
/* ------------------------------------------------------------------ */

/**
 * Version a client of this build sends by default (v2: summary -> smart meeting notes, ARCHITECTURE §12).
 * Stays 2 until every first-party client handles v3 (ARCHITECTURE §17.1, deviation D1).
 */
export const PROTOCOL_VERSION = 2 as const;
/** Newest version the server speaks. v3 = speakers (ARCHITECTURE §17). */
export const LATEST_PROTOCOL_VERSION = 3 as const;
/** Versions accepted in session.start / session.resume. */
export const SUPPORTED_PROTOCOL_VERSIONS = [2, 3] as const;
export type ProtocolVersion = (typeof SUPPORTED_PROTOCOL_VERSIONS)[number];

/** WebSocket path on the backend (same origin as the REST API). */
export const WS_PATH = '/ws' as const;
/** REST prefix. */
export const API_PREFIX = '/api' as const;

/** Max size of one JSON text frame (either direction). */
export const MAX_TEXT_MESSAGE_BYTES = 65_536;
/** Max size of one binary audio frame (1 s of 16 kHz PCM16 mono). */
export const MAX_AUDIO_FRAME_BYTES = 32_000;

/** ISO-8601 UTC timestamp string, e.g. "2026-11-20T14:03:00.000Z". */
export type IsoDateString = string;

/* ------------------------------------------------------------------ */
/* 2. Languages                                                        */
/* ------------------------------------------------------------------ */

/** ISO 639-1 codes supported in the MVP UI (all supported by Soniox + Claude). */
export const LANGUAGE_CODES = ['tr', 'en', 'de', 'fr', 'es', 'it', 'pt', 'nl', 'ru', 'ar'] as const;
export type LanguageCode = (typeof LANGUAGE_CODES)[number];

export interface LanguageInfo {
  code: LanguageCode;
  /** English name, e.g. "Turkish". */
  englishName: string;
  /** Native name, e.g. "Türkçe". */
  nativeName: string;
}

export const LANGUAGES: readonly LanguageInfo[] = [
  { code: 'tr', englishName: 'Turkish', nativeName: 'Türkçe' },
  { code: 'en', englishName: 'English', nativeName: 'English' },
  { code: 'de', englishName: 'German', nativeName: 'Deutsch' },
  { code: 'fr', englishName: 'French', nativeName: 'Français' },
  { code: 'es', englishName: 'Spanish', nativeName: 'Español' },
  { code: 'it', englishName: 'Italian', nativeName: 'Italiano' },
  { code: 'pt', englishName: 'Portuguese', nativeName: 'Português' },
  { code: 'nl', englishName: 'Dutch', nativeName: 'Nederlands' },
  { code: 'ru', englishName: 'Russian', nativeName: 'Русский' },
  { code: 'ar', englishName: 'Arabic', nativeName: 'العربية' },
] as const;

export const DEFAULT_SOURCE_LANGUAGE: LanguageCode = 'tr';
export const DEFAULT_TARGET_LANGUAGE: LanguageCode = 'en';
export const DEFAULT_BIDIRECTIONAL = true;

/** Preferred notes language. Rule: tr ∈ {source, target} ? ["tr"] : [target]  (ARCHITECTURE §12.3). */
export const DEFAULT_NOTES_LANGUAGE: LanguageCode = 'tr';
/** "Both" = 2. */
export const MAX_NOTES_LANGUAGES = 2;
/** v3 (ARCHITECTURE §22.1): the primary target language plus at most 2 extra target languages. */
export const MAX_TARGET_LANGUAGES = 3;

/* ------------------------------------------------------------------ */
/* 3. Audio format                                                     */
/* ------------------------------------------------------------------ */

/**
 * The ONLY audio format on the wire (browser -> backend -> STT):
 * raw little-endian signed 16-bit PCM, 16 kHz, mono, no header.
 * The browser sends one binary WS frame per ~100 ms (3200 bytes).
 */
export interface AudioFormat {
  encoding: 'pcm_s16le';
  sampleRate: 16000;
  channels: 1;
}

export const AUDIO_FORMAT: AudioFormat = {
  encoding: 'pcm_s16le',
  sampleRate: 16000,
  channels: 1,
};

/** Recommended frame duration; backend accepts any even byte length <= MAX_AUDIO_FRAME_BYTES. */
export const AUDIO_FRAME_DURATION_MS = 100;
/** 100 ms * 16000 Hz * 2 bytes. */
export const AUDIO_FRAME_BYTES = 3200;

/** Which capture devices contribute to the (mixed) stream. */
export type AudioSourceKind = 'mic' | 'tab';
/**
 * MVP always sends a single mixed stream; per-source streams are post-MVP.
 * v3: with the optional audio.levels hint the backend may set "mic" or "tab" per segment (ARCHITECTURE §17.7);
 * without it every segment stays "mixed". The values are valid in v2, so `source` is not stripped for v2.
 */
export type SegmentSource = AudioSourceKind | 'mixed';

/* ---- v3: audio.levels hint (ARCHITECTURE §17.7). v2 connections never send it. ---- */

/** v3: duration of one level frame (ms). AudioLevelsMessage.frameMs must equal it. */
export const AUDIO_LEVELS_FRAME_MS = 100;
/** v3: max values per source in one audio.levels message (50 frames = 5 s). Min is 1. */
export const MAX_AUDIO_LEVELS_PER_MESSAGE = 50;
/** v3: lowest level, in integer dBFS. Also means "no signal / source not captured". Levels are integers in [-100, 0]. */
export const AUDIO_LEVEL_MIN_DBFS = -100;
/** v3: highest level, in integer dBFS (full scale). */
export const AUDIO_LEVEL_MAX_DBFS = 0;

/* ------------------------------------------------------------------ */
/* 4. Error codes                                                      */
/* ------------------------------------------------------------------ */

export const ERROR_CODES = [
  // Client-side only (raised in the browser, never sent by the server)
  'AUDIO_PERMISSION_DENIED',
  'AUDIO_DEVICE_NOT_FOUND',
  'AUDIO_CAPTURE_FAILED',
  'TAB_AUDIO_NOT_SHARED',
  'TAB_AUDIO_ENDED',
  'BROWSER_UNSUPPORTED',
  'CONNECTION_LOST',
  // Protocol / session
  'INVALID_MESSAGE',
  'UNSUPPORTED_PROTOCOL_VERSION',
  'UNSUPPORTED_LANGUAGE',
  'INVALID_AUDIO_FORMAT',
  'INVALID_STATE',
  'SESSION_NOT_FOUND',
  'SESSION_ENDED',
  'RESUME_REJECTED',
  'AUDIO_BUFFER_OVERFLOW',
  'SESSION_LIMIT_REACHED',
  // Launch limits (ARCHITECTURE §21): per-user daily meeting minutes; server-wide daily cost guard
  'USAGE_LIMIT_REACHED',
  'CAPACITY_REACHED',
  // STT
  'STT_UNAVAILABLE',
  'STT_AUTH_FAILED',
  'STT_QUOTA_EXCEEDED',
  'STT_RATE_LIMITED',
  'STT_STREAM_DROPPED',
  'STT_BAD_REQUEST',
  // Translation (LLM)
  'TRANSLATION_FAILED',
  'TRANSLATION_TIMEOUT',
  'TRANSLATION_RATE_LIMITED',
  'TRANSLATION_REFUSED',
  // Notes (LLM)
  'NOTES_FAILED',
  'NOTES_TIMEOUT',
  'NOTES_REFUSED',
  'NOTES_TRANSLATION_FAILED',
  'TRANSCRIPT_EMPTY',
  // Shared LLM
  'LLM_AUTH_FAILED',
  // Accounts and extension credentials (ARCHITECTURE §14)
  'EMAIL_TAKEN',
  'INVALID_CREDENTIALS',
  'RATE_LIMITED',
  'UNAUTHENTICATED',
  'TOKEN_EXPIRED',
  // Recording notice / consent (ARCHITECTURE §16)
  'CONSENT_REQUIRED',
  // OAuth integrations and destination exports (ARCHITECTURE §18)
  'INTEGRATION_NOT_CONNECTED',
  'INTEGRATION_AUTH_FAILED',
  'EXPORT_FAILED',
  // Server
  'STORAGE_FAILED',
  'NOT_FOUND',
  'INTERNAL_ERROR',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

/** Serializable error info used across the WS protocol, REST and provider interfaces. */
export interface ErrorInfo {
  code: ErrorCode;
  /** Human-readable, English, safe to show/log (never contains secrets). */
  message: string;
  /** True if the same operation may succeed if retried later. */
  retryable: boolean;
  /** Optional hint from upstream rate limiting. */
  retryAfterMs?: number;
}

/* ------------------------------------------------------------------ */
/* 5. Domain model                                                     */
/* ------------------------------------------------------------------ */

/** Opaque, unguessable session id (crypto.randomUUID()). */
export type SessionId = string;
/** Segment id, unique within a session, e.g. "seg-000001". Assigned by backend. */
export type SegmentId = string;

/* ---- Speakers (v3, ARCHITECTURE §17) ---- */

/** Session-scoped speaker id "spk-<n>" (n = Speaker.ordinal). Opaque to clients: never parse it. */
export type SpeakerId = string;

/**
 * Where the speaker's identity / current name comes from.
 * diarization = STT voice separation; channel = synthetic "Me"/"Others" from mic/tab levels;
 * platform = named from the meeting page (issue #3); manual = set by the user.
 */
export type SpeakerOrigin = 'diarization' | 'channel' | 'platform' | 'manual';

/** Max length of Speaker.displayName (code points, after trimming). */
export const MAX_SPEAKER_NAME_LENGTH = 60;

export interface Speaker {
  id: SpeakerId;
  /** 1-based, session-wide, allocation order; never reused. UIs may localize labels with it ("Konuşmacı 2"). */
  ordinal: number;
  /** Server default name: "Speaker <ordinal>", or "Me" / "Others" for channel speakers. Never changes. */
  label: string;
  /** User/platform name; null = show the label. 1–60 chars, trimmed. */
  displayName: string | null;
  origin: SpeakerOrigin;
  /** Set when merged; always points to a speaker whose mergedInto is null (server keeps chains flat). Permanent. */
  mergedInto: SpeakerId | null;
  /** True for the speaker judged to be the person at this device (mic-dominant, ARCHITECTURE §17.7). Absent = false. */
  isLocalUser?: boolean;
  /** Set when displayName came from the speaker's own introduction ("my name is ..."); absent for manual/none (ARCHITECTURE §17.12). */
  nameSource?: 'self-intro';
}

/** What the client asks for in session.start (optional fields get server defaults). */
export interface SessionConfigInput {
  sourceLanguage: LanguageCode;
  targetLanguage: LanguageCode;
  /** Default true: segments detected in targetLanguage are translated into sourceLanguage. */
  bidirectional?: boolean;
  /**
   * Ordered, 1–2 distinct languages, each equal to sourceLanguage or targetLanguage.
   * [0] = primary (final notes are generated in it), [1] = translated from the primary.
   * Omitted or empty -> default rule (ARCHITECTURE §12.3).
   */
  notesLanguages?: LanguageCode[];
  /** Informational: which sources the client mixed into the stream. */
  audioSources: AudioSourceKind[];
  /** v3 only: per-session override of the server default (DIARIZATION). Ignored on v2 connections. */
  diarization?: boolean;
  /**
   * v3 only (ARCHITECTURE §22.1): 0–2 extra target languages, distinct, none equal to the source or the target.
   * Every final is translated into each of them (except into its own language). Ignored on v2 connections.
   */
  extraTargetLanguages?: LanguageCode[];
  /**
   * v3 only (ARCHITECTURE §22.2): id of one of the caller's glossaries. Unknown or someone else's -> fatal NOT_FOUND.
   * Ignored on v2 connections.
   */
  glossaryId?: string;
  /**
   * The user confirmed that participants were told about the recording (ARCHITECTURE §16). Required when the server
   * runs with REQUIRE_CONSENT=true; otherwise optional and stored when valid.
   */
  consent?: SessionConsentInput;
}

export type ConsentMethod = 'user_confirmed' | 'bot_announced';

export interface SessionConsentInput {
  /** Version of the notice text shown to the user (GET /api/consent/notice). */
  noticeVersion: string;
  method: ConsentMethod;
  /** When the user confirmed, client clock. */
  confirmedAt: IsoDateString;
}

/** Stored consent record: who, when, which notice, how. */
export interface ConsentRecord extends SessionConsentInput {
  /** Account that confirmed; null in anonymous local mode. */
  userId: string | null;
  /** Server time the session started with this consent. */
  recordedAt: IsoDateString;
}

/** GET /api/consent/notice?lang=<code> */
export interface ConsentNoticeResponse {
  version: string;
  /** Language of `text` (falls back to "en"). */
  language: LanguageCode;
  text: string;
}

/** Effective config after defaults are applied by the backend. */
export interface SessionConfig {
  sourceLanguage: LanguageCode;
  targetLanguage: LanguageCode;
  bidirectional: boolean;
  /** Effective notes languages, never empty. May grow after the meeting (POST /notes/:lang). */
  notesLanguages: LanguageCode[];
  audioSources: AudioSourceKind[];
  /** Server feature flag (TRANSLATE_PARTIALS): draft translations of partials are sent. */
  translatePartials: boolean;
  /** Server feature flag (LIVE_NOTES): live notes drafts are produced during the meeting. */
  liveNotes: boolean;
  /** Effective diarization flag. Always set by the server; optional only for type compatibility. Absent = false. */
  diarization?: boolean;
  /** v3 (ARCHITECTURE §22.1): extra target languages, config order. Present only when non-empty; absent = none. */
  extraTargetLanguages?: LanguageCode[];
  /** v3 (ARCHITECTURE §22.2): the glossary used by this meeting. Absent = none. */
  glossaryId?: string;
}

/**
 * active    — client connected, audio flowing.
 * detached  — client WS dropped; waiting up to SESSION_RESUME_GRACE_MS for session.resume.
 * ending    — end requested; draining STT and pending translations.
 * ended     — transcript persisted; notes may still be pending (see NotesInfo).
 * failed    — unrecoverable error; whatever was transcribed is still persisted.
 */
export type SessionState = 'active' | 'detached' | 'ending' | 'ended' | 'failed';

/**
 * pending   — final segment received, translation requested.
 * streaming — translation.partial messages are arriving.
 * done      — translation.final received.
 * failed    — translation.failed received (client may send translation.retry).
 * skipped   — no translation needed (segment already in the target language, one-way mode).
 */
export type TranslationStatus = 'pending' | 'streaming' | 'done' | 'failed' | 'skipped';

export interface SegmentTranslation {
  status: TranslationStatus;
  /** Language the segment is translated into. */
  language: LanguageCode;
  /** Null until status is "streaming" or "done". */
  text: string | null;
  error?: ErrorInfo;
}

/** A finalized piece of speech (roughly one sentence). Immutable once final, except `translation`. */
export interface TranscriptSegment {
  id: SegmentId;
  /** 0-based position in the session; ordering key. */
  index: number;
  text: string;
  /** Detected language; null if the STT could not tell. */
  language: LanguageCode | null;
  /** Milliseconds on the session audio timeline (0 = first audio byte of the session). */
  startMs: number;
  endMs: number;
  source: SegmentSource;
  /** Null only in transient states before the backend decided how to translate. */
  translation: SegmentTranslation | null;
  /** When the backend received the final transcript. */
  finalizedAt: IsoDateString;
  /** v3: speaker as assigned when the segment became final (immutable). Resolve merges via Speaker.mergedInto. */
  speakerId?: SpeakerId;
  /**
   * v3 (ARCHITECTURE §22.1): translations into the extra target languages that apply to this segment (every extra
   * language except the segment's own), in SessionConfig.extraTargetLanguages order. Absent when none applies.
   */
  extraTranslations?: SegmentTranslation[];
}

/** The currently open (not yet final) segment. */
export interface TranscriptPartial {
  segmentId: SegmentId;
  /** Increments with every update of this partial; clients ignore stale revisions. */
  revision: number;
  /** Full current text of the open segment (not a delta). Empty string = discard the partial. */
  text: string;
  language: LanguageCode | null;
  startMs: number;
  /** v3: current (unstable) speaker of the open segment; only ids already announced in speakers.update. */
  speakerId?: SpeakerId;
}

/* ---- Smart meeting notes (ARCHITECTURE §12) ---- */

export type NotesStatus = 'not_started' | 'pending' | 'ready' | 'failed';
/** live = draft updated during the meeting; final = end-of-meeting notes from the full transcript. */
export type NotesKind = 'live' | 'final';
/** generated = written from the transcript; translated = translated from the primary-language final notes. */
export type NotesOrigin = 'generated' | 'translated';

/** One bullet: a key point, a decision or an open question. */
export interface NoteItem {
  text: string;
  /** Supporting segments in transcript order (may be empty). */
  sourceSegmentIds: SegmentId[];
  /** v3: who said / proposed / asked this (non-empty when present). */
  speakerIds?: SpeakerId[];
}

export interface ActionItem {
  /** Person/team responsible as named in the meeting; null if not stated. (The name at generation time.) */
  owner: string | null;
  task: string;
  /** Deadline as stated (ISO date if explicit, otherwise free text like "next Friday"); null if none. */
  due: string | null;
  sourceSegmentIds: SegmentId[];
  /** v3: the speaker who committed or was assigned. Renders use this speaker's CURRENT name. */
  ownerSpeakerId?: SpeakerId;
}

/* ---- Key moments (ARCHITECTURE §22.3, issue #10) ---- */

/** What kind of turning point a moment is. `bookmark` moments come from the user's bookmarks (§22.4), never from the model alone. */
export type MomentKind = 'decision' | 'action' | 'question' | 'key' | 'bookmark';

/** Largest number of model-written (non-bookmark) moments per notes kind. */
export const MAX_MOMENTS = { final: 15, live: 8 } as const;

/** Two non-bookmark moments of the same kind closer than this are one moment. */
export const MOMENT_MERGE_WINDOW_MS = 10_000;

/** A turning point of the meeting with its place on the timeline. */
export interface NoteMoment {
  text: string;
  kind: MomentKind;
  /** Milliseconds from the meeting start: the start of the first source segment (the model never gives times). */
  atMs: number;
  /** Supporting segments in transcript order (never empty for model-written moments). */
  sourceSegmentIds: SegmentId[];
}

/* ---- Bookmarks (ARCHITECTURE §22.4, issue #10) ---- */

export const MAX_BOOKMARKS_PER_SESSION = 100;
/** At most one NEW bookmark per session in this interval (a repeated clientId is not new). */
export const BOOKMARK_MIN_INTERVAL_MS = 1000;
export const MAX_BOOKMARK_NOTE_LENGTH = 200;
/** A bookmark links to the final segments overlapping [atMs - window, atMs + window]. */
export const BOOKMARK_LINK_WINDOW_MS = 10_000;
/** Default `atMs` of a bookmark made during the meeting: this long before the audio received so far. */
export const BOOKMARK_DEFAULT_LEAD_MS = 5_000;
/** `clientId` of a bookmark: 1 to 64 characters of [A-Za-z0-9_-]. */
export const BOOKMARK_CLIENT_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** A point of the meeting the user marked. Not part of the v2 protocol. */
export interface Bookmark {
  id: string;
  sessionId: SessionId;
  /** Chosen by the client; makes a repeated request idempotent. */
  clientId: string;
  /** Milliseconds from the meeting start. */
  atMs: number;
  note: string | null;
  /** Final segments overlapping the window around `atMs`, transcript order (may grow when later segments arrive). */
  segmentIds: SegmentId[];
  createdAt: IsoDateString;
}

/** GET /api/sessions/:id/bookmarks */
export interface BookmarksResponse {
  bookmarks: Bookmark[];
}

/** POST /api/sessions/:id/bookmarks (201, or 200 when the clientId existed) and PATCH (200). */
export interface BookmarkResponse {
  bookmark: Bookmark;
}

/** Body of POST /api/sessions/:id/bookmarks. `atMs` is required once the meeting is over. */
export interface BookmarkCreateRequest {
  clientId?: string;
  atMs?: number;
  note?: string | null;
}

/** Body of PATCH /api/sessions/:id/bookmarks/:bid (at least one field). `note: null` clears the note. */
export interface BookmarkPatchRequest {
  note?: string | null;
  atMs?: number;
}

/** Smart meeting notes in ONE language. */
export interface MeetingNotes {
  sessionId: SessionId;
  kind: NotesKind;
  language: LanguageCode;
  origin: NotesOrigin;
  /** Language of the notes this one was translated from; null when origin is "generated". */
  translatedFrom: LanguageCode | null;
  /** Short title (≤ ~10 words). */
  title: string;
  /** 2–4 sentences (live: ≤ 3). */
  overview: string;
  keyPoints: NoteItem[];
  decisions: NoteItem[];
  actionItems: ActionItem[];
  openQuestions: NoteItem[];
  /**
   * 3 to 8 short keywords or key phrases in the notes language, most important first, no duplicates,
   * each at most 4 words. Optional: absent in legacy/stored notes and when the model gave none.
   */
  keywords?: string[];
  /** v3: turning points in chronological order (§22.3). Absent in legacy notes and when there are none. */
  moments?: NoteMoment[];
  /** The notes cover final segments with index < coveredSegmentCount. */
  coveredSegmentCount: number;
  generatedAt: IsoDateString;
  /** Model id that produced this variant (translator model for translated ones), or "mock". */
  model: string;
}

/** State of the FINAL notes in one language. */
export interface NotesVariantState {
  language: LanguageCode;
  /** variants[0] is always "generated"; the others are "translated". */
  origin: NotesOrigin;
  status: NotesStatus;
  /** Non-null iff status is "failed". */
  error: ErrorInfo | null;
}

/** Notes state of a session. */
export interface NotesInfo {
  /** Same order as SessionConfig.notesLanguages; variants[0] = primary. */
  variants: NotesVariantState[];
  /**
   * v3 only (ARCHITECTURE §17.13): present while the post-meeting speaker pass runs (speakers are being corrected
   * from the whole recording); the final notes start after it. Never persisted; v2 connections never see it.
   * Absent = no pass running.
   */
  speakerPass?: 'running';
}

export type ServiceMode = 'real' | 'mock';

export interface ServiceModes {
  stt: { provider: string; mode: ServiceMode };
  translator: { model: string; mode: ServiceMode };
  /** Final notes (replaces "summarizer"). Notes translation uses the translator model. */
  notes: { model: string; mode: ServiceMode };
  /** Live drafts. enabled=false when LIVE_NOTES=false. */
  liveNotes: { model: string; mode: ServiceMode; enabled: boolean };
}

export type SttConnectionStatus = 'connecting' | 'connected' | 'reconnecting' | 'down';
export type ServiceHealth = 'ok' | 'degraded' | 'down';
/** "off" = live notes disabled for this session. */
export type LiveNotesHealth = ServiceHealth | 'off';

export interface TranscriptDownloads {
  /** Relative URL, e.g. "/api/sessions/<id>/transcript?format=md". */
  markdown: string;
  text: string;
  /** "/api/sessions/<id>/notes?format=md" (all ready languages). Append "&lang=<code>" for one language. */
  notes: string;
}

/* ------------------------------------------------------------------ */
/* 6. WebSocket messages: client -> server (JSON text frames)          */
/* ------------------------------------------------------------------ */
/*
 * Binary frames (client -> server): raw PCM per AudioFormat, even length,
 * <= MAX_AUDIO_FRAME_BYTES, only accepted while the session is "active"
 * on this connection (after session.started / session.snapshot).
 * Binary frames received before that are dropped with an INVALID_STATE error.
 * Notes actions (regenerate, add a language) go over REST, not WS.
 */

export interface SessionStartMessage {
  type: 'session.start';
  protocolVersion: ProtocolVersion;
  config: SessionConfigInput;
  audio: AudioFormat;
}

/** Re-attach to a detached session after a WS reconnect. */
export interface SessionResumeMessage {
  type: 'session.resume';
  protocolVersion: ProtocolVersion;
  sessionId: SessionId;
  resumeToken: string;
}

/** User pressed "Stop". Server drains, persists and starts the final notes. */
export interface SessionEndMessage {
  type: 'session.end';
}

/** Ask the server to retry a failed translation. */
export interface TranslationRetryMessage {
  type: 'translation.retry';
  segmentId: SegmentId;
  /** v3 (ARCHITECTURE §22.1): an extra target language to retry. Absent = the primary translation. */
  language?: LanguageCode;
}

/** App-level heartbeat (every 10 s). `t` = client Date.now(). */
export interface PingMessage {
  type: 'ping';
  t: number;
}

/**
 * Extension credential (ARCHITECTURE §14.5). Sent as the first text frame by clients that cannot use the web
 * session cookie (the Chrome extension). Version-independent like `ping`; tokens never go in the URL.
 * No reply on success; failures are fatal UNAUTHENTICATED / TOKEN_EXPIRED errors.
 */
export interface AuthMessage {
  type: 'auth';
  token: string;
}

export type ClientMessage =
  | AuthMessage
  | SessionStartMessage
  | SessionResumeMessage
  | SessionEndMessage
  | TranslationRetryMessage
  | PingMessage;

export type ClientMessageType = ClientMessage['type'];

/**
 * v3 only (optional hint, ARCHITECTURE §17.7): mic and tab levels measured separately before mixing.
 * v2 connections get a non-fatal INVALID_MESSAGE. Never stored or logged by the server.
 */
export interface AudioLevelsMessage {
  type: 'audio.levels';
  /** Session audio timeline ms of the first frame (= audio actually sent before it / 32 bytes per ms). */
  fromMs: number;
  frameMs: 100;
  /** One dBFS integer per 100 ms frame, [-100, 0]; equal lengths; 1..MAX_AUDIO_LEVELS_PER_MESSAGE values. */
  mic: number[];
  tab: number[];
}

/**
 * v3 only (ARCHITECTURE §22.4): mark the current point of the meeting. Idempotent by `clientId`.
 * Defaults: `atMs` = audio received so far - BOOKMARK_DEFAULT_LEAD_MS (min 0); no note.
 */
export interface MomentMarkMessage {
  type: 'moment.mark';
  clientId: string;
  atMs?: number;
  note?: string;
}

/* ---- Meeting platform speakers (v3 only, ARCHITECTURE §16.5): who the meeting page shows as speaking ---- */

export type MeetingPlatform = 'meet' | 'teams' | 'zoom';
export const MEETING_PLATFORMS: readonly MeetingPlatform[] = ['meet', 'teams', 'zoom'];
/** Contract limits (the extension enforces them too). */
export const MAX_MEETING_PARTICIPANTS = 50;
export const MAX_PARTICIPANT_NAME_LENGTH = 80;
export const MAX_PARTICIPANT_ID_LENGTH = 128;
export const MAX_SPEAKING_EDGES_PER_MESSAGE = 100;

export interface MeetingParticipant {
  /** Stable opaque id from the meeting page (never a name). */
  pid: string;
  /** Display name as the page shows it (sanitized, ≤ 80 characters; may be empty). Never logged. */
  name: string;
  /** The local user's own tile. */
  isSelf: boolean;
}

/** v3 only: full replace of the roster. `at` = session audio timeline ms. */
export interface MeetingParticipantsMessage {
  type: 'meeting.participants';
  platform: MeetingPlatform;
  at: number;
  participants: MeetingParticipant[];
}

export interface SpeakingEdge {
  pid: string;
  speaking: boolean;
  /** Session audio timeline ms. */
  at: number;
}

/** v3 only: speaking indicator edges, batched (≤ 100 per message). */
export interface MeetingSpeakingMessage {
  type: 'meeting.speaking';
  platform: MeetingPlatform;
  events: SpeakingEdge[];
}

/** Every client message a v3 connection may send. ClientMessage stays the v2 set. */
export type ClientMessageV3 = ClientMessage | AudioLevelsMessage | MomentMarkMessage | MeetingParticipantsMessage | MeetingSpeakingMessage;
export type ClientMessageV3Type = ClientMessageV3['type'];

/* ------------------------------------------------------------------ */
/* 7. WebSocket messages: server -> client (JSON text frames)          */
/* ------------------------------------------------------------------ */

export interface SessionStartedMessage {
  type: 'session.started';
  sessionId: SessionId;
  /** Secret needed for session.resume; keep in memory (sessionStorage at most). */
  resumeToken: string;
  config: SessionConfig;
  startedAt: IsoDateString;
  services: ServiceModes;
  downloads: TranscriptDownloads;
}

/** Sent instead of session.started after a successful session.resume. Full state replace. */
export interface SessionSnapshotMessage {
  type: 'session.snapshot';
  sessionId: SessionId;
  state: SessionState;
  config: SessionConfig;
  startedAt: IsoDateString;
  segments: TranscriptSegment[];
  partial: TranscriptPartial | null;
  notes: NotesInfo;
  liveNotes: MeetingNotes | null;
  /** Ready final variants, NotesInfo.variants order. */
  finalNotes: MeetingNotes[];
  services: ServiceModes;
  downloads: TranscriptDownloads;
  /** v3: every speaker of the session (incl. merged ones), ordinal order. */
  speakers?: Speaker[];
  /** v3: the bookmarks of the session, by `atMs`; only present when there are some (§22.4). */
  bookmarks?: Bookmark[];
}

/** Live update of the open segment. Replaces the previous partial with the same segmentId. */
export interface TranscriptPartialMessage extends TranscriptPartial {
  type: 'transcript.partial';
}

/**
 * A segment became final. `segment.id` equals the segmentId of the preceding partial(s), if any.
 * `segment.translation.status` is "pending" or "skipped".
 */
export interface TranscriptFinalMessage {
  type: 'transcript.final';
  segment: TranscriptSegment;
}

/**
 * Optional (only if SessionConfig.translatePartials): provisional translation of an OPEN partial.
 * Show greyed out; replaced by translation.partial/final of the same segmentId.
 */
export interface TranslationDraftMessage {
  type: 'translation.draft';
  segmentId: SegmentId;
  /** Revision of the partial that was translated; ignore if older than the shown partial. */
  revision: number;
  language: LanguageCode;
  text: string;
}

/** Streaming translation of a FINAL segment. `text` is the full text so far (not a delta). */
export interface TranslationPartialMessage {
  type: 'translation.partial';
  segmentId: SegmentId;
  language: LanguageCode;
  text: string;
}

export interface TranslationFinalMessage {
  type: 'translation.final';
  segmentId: SegmentId;
  language: LanguageCode;
  text: string;
  /** Translation call duration (request -> complete) on the server. */
  translationMs: number;
  /** Estimated end of speech -> translation complete on the server (audio timeline based). */
  pipelineMs: number;
}

export interface TranslationFailedMessage {
  type: 'translation.failed';
  segmentId: SegmentId;
  error: ErrorInfo;
  /** v3 (ARCHITECTURE §22.1): the extra target language that failed. Absent = the primary translation (v2 stream). */
  language?: LanguageCode;
}

/** Sent on connect and whenever any field changes. */
export interface StatusMessage {
  type: 'status';
  sessionId: SessionId;
  state: SessionState;
  stt: SttConnectionStatus;
  translation: ServiceHealth;
  liveNotes: LiveNotesHealth;
  services: ServiceModes;
}

/**
 * fatal=true: the session (or the requested operation, e.g. session.start) cannot continue;
 * the server closes the session/socket afterwards. fatal=false: a warning, keep going.
 */
export interface ErrorMessage {
  type: 'error';
  error: ErrorInfo;
  fatal: boolean;
  segmentId?: SegmentId;
}

export interface SessionEndedMessage {
  type: 'session.ended';
  sessionId: SessionId;
  endedAt: IsoDateString;
  durationMs: number;
  segmentCount: number;
  /** Why it ended. */
  reason: 'user' | 'resume_timeout' | 'max_duration' | 'server_shutdown' | 'error';
  downloads: TranscriptDownloads;
  notes: NotesInfo;
}

/** Latest live draft (kind "live", primary language). Replaces the previous draft. */
export interface NotesLiveMessage {
  type: 'notes.live';
  sessionId: SessionId;
  notes: MeetingNotes;
}

/** Final notes in one language are ready (kind "final"). Always followed by notes.status. */
export interface NotesReadyMessage {
  type: 'notes.ready';
  sessionId: SessionId;
  notes: MeetingNotes;
}

/** NotesInfo changed (any variant became pending / ready / failed). Full replace. */
export interface NotesStatusMessage {
  type: 'notes.status';
  sessionId: SessionId;
  notes: NotesInfo;
}

export interface PongMessage {
  type: 'pong';
  /** Echo of PingMessage.t. */
  t: number;
  serverTime: number;
}

/**
 * v3 only (ARCHITECTURE §22.4): a bookmark was created or changed (also when a later final segment got linked,
 * and as the answer to a repeated `clientId`). Always the full bookmark; the same id replaces the earlier one.
 */
export interface MomentAddedMessage {
  type: 'moment.added';
  moment: Bookmark;
}

export type ServerMessage =
  | SessionStartedMessage
  | SessionSnapshotMessage
  | TranscriptPartialMessage
  | TranscriptFinalMessage
  | TranslationDraftMessage
  | TranslationPartialMessage
  | TranslationFinalMessage
  | TranslationFailedMessage
  | StatusMessage
  | ErrorMessage
  | SessionEndedMessage
  | NotesLiveMessage
  | NotesReadyMessage
  | NotesStatusMessage
  | PongMessage;

export type ServerMessageType = ServerMessage['type'];

/**
 * v3: the session's speaker list changed. Full replace (incl. merged speakers), ordinal order.
 * Sent before the first transcript.final that references a new speaker (ARCHITECTURE §17.3).
 */
export interface SpeakersUpdateMessage {
  type: 'speakers.update';
  sessionId: SessionId;
  speakers: Speaker[];
}

/** v3: an export job changed state (ARCHITECTURE §18.5). Sent only to the job owner's v3 connections. */
export interface ExportJobUpdateMessage {
  type: 'export.job';
  job: ExportJob;
}

/** Every server message a v3 connection may receive. ServerMessage stays the v2 set. */
export type ServerMessageV3 = ServerMessage | SpeakersUpdateMessage | ExportJobUpdateMessage | MomentAddedMessage;
export type ServerMessageV3Type = ServerMessageV3['type'];

/** The message types a v2 connection may receive (all others are dropped by the server). */
export const V2_SERVER_MESSAGE_TYPES: readonly ServerMessageType[] = [
  'session.started',
  'session.snapshot',
  'transcript.partial',
  'transcript.final',
  'translation.draft',
  'translation.partial',
  'translation.final',
  'translation.failed',
  'status',
  'error',
  'session.ended',
  'notes.live',
  'notes.ready',
  'notes.status',
  'pong',
];

/* ------------------------------------------------------------------ */
/* 8. REST request/response types                                      */
/* ------------------------------------------------------------------ */

/** Body of every non-2xx JSON response. */
export interface ApiErrorResponse {
  error: ErrorInfo;
}

/* ---- OAuth integrations and destination exports (ARCHITECTURE §18) ---- */

export const INTEGRATION_PROVIDERS = ['notion', 'google-docs'] as const;
export type IntegrationProvider = (typeof INTEGRATION_PROVIDERS)[number];
export type IntegrationStatus = 'connected' | 'needs_reauth';

export interface IntegrationSummary {
  provider: IntegrationProvider;
  /** False when the server has no client id/secret for the provider. */
  available: boolean;
  status: IntegrationStatus | 'not_connected';
  accountLabel: string | null;
  scopes: string[];
  /** ISO date of the first connection, null when not connected. */
  connectedAt: IsoDateString | null;
}

export interface IntegrationsResponse {
  /** False when the server runs without TOKEN_ENCRYPTION_KEY / redirect base URL. */
  enabled: boolean;
  providers: IntegrationSummary[];
}

export const EXPORT_DESTINATIONS = ['notion', 'google-docs'] as const;
export type ExportDestination = (typeof EXPORT_DESTINATIONS)[number];
export type ExportJobStatus = 'pending' | 'done' | 'failed';

/** Every kind of job behind GET /api/export-jobs/:jobId (ARCHITECTURE §19.1). */
export type JobDestination = ExportDestination | 'email' | ShareDestinationKind;

export interface ExportJob {
  jobId: string;
  sessionId: SessionId;
  destination: JobDestination;
  status: ExportJobStatus;
  /** Page / Doc URL once done. */
  url?: string;
  error?: ErrorInfo;
  createdAt: IsoDateString;
  updatedAt: IsoDateString;
}

/* ---- Sharing: email, Slack and signed webhooks (ARCHITECTURE §19) ---- */

export type ShareDestinationKind = 'slack_webhook' | 'webhook';
export type ShareEvent = 'notes.ready';

/** POST /api/sessions/:id/email */
export interface EmailShareRequest {
  to: string[];
  lang: LanguageCode;
  include: ('notes' | 'transcript')[];
  message?: string;
  subject?: string;
  attachPdf?: boolean;
}

/** A saved destination as returned by the API: the URL is masked and the secret is never included. */
export interface ShareDestination {
  id: string;
  kind: ShareDestinationKind;
  name: string;
  /** `https://<host>/…<last 4 chars of the path>`. */
  maskedUrl: string;
  events: ShareEvent[];
  lang: LanguageCode | null;
  autoSend: boolean;
  createdAt: IsoDateString;
}

export interface CreateShareDestinationRequest {
  kind: ShareDestinationKind;
  name: string;
  url: string;
  events: ShareEvent[];
  lang?: LanguageCode;
  autoSend: boolean;
}

export interface CreateShareDestinationResponse {
  destination: ShareDestination;
  /** Webhook destinations only, shown exactly once. */
  secret?: string;
}

export interface ShareDestinationsResponse {
  destinations: ShareDestination[];
}

/** POST /api/sessions/:id/share */
export interface ShareRequest {
  destinationId: string;
}

/** JSON body of a generic webhook delivery (signed with X-Minuvo-Signature). */
export interface WebhookPayload {
  event: ShareEvent;
  sessionId: SessionId;
  notes: MeetingNotes;
  speakers?: Speaker[];
  links: { session: string };
}

/* ---- Accounts (ARCHITECTURE §14) ---- */

/** Public account data. The password and its hash are never returned. */
export interface AuthUser {
  id: string;
  name: string;
  email: string;
}

/** POST /api/auth/signup */
export interface SignupRequest {
  name: string;
  email: string;
  password: string;
}

/** POST /api/auth/login */
export interface LoginRequest {
  email: string;
  password: string;
}

/** 201 signup, 200 login, 200 GET /api/auth/me */
export interface AuthUserResponse {
  user: AuthUser;
}

/** POST /api/extension/token, and an approved pairing poll. */
export interface ExtensionTokenResponse {
  token: string;
  expiresAt: IsoDateString;
}

/** POST /api/extension/pair: the extension shows `code` (and a link with `pairingId`), then polls with `pollToken`. */
export interface ExtensionPairStartResponse {
  pairingId: string;
  code: string;
  pollToken: string;
  expiresAt: IsoDateString;
}

/** POST /api/extension/pair/claim (web session cookie). */
export interface ExtensionPairClaimRequest {
  pairingId: string;
  code: string;
}

/** GET /api/extension/pair/:id (Authorization: Bearer <pollToken>). */
export type ExtensionPairPollResponse =
  | { status: 'pending'; expiresAt: IsoDateString }
  | ({ status: 'approved' } & ExtensionTokenResponse);

/** GET /api/health */
export interface HealthResponse {
  status: 'ok';
  version: string;
  uptimeSec: number;
  services: ServiceModes;
}

/* ---- Going online: health, readiness, metrics (ARCHITECTURE §21) ---- */

/** GET /healthz: liveness. No database access, no personal data. */
export interface LivenessResponse {
  status: 'ok';
}

/** GET /readyz: 200 with status "ready", 503 with "not_ready". No personal data. */
export interface ReadinessResponse {
  status: 'ready' | 'not_ready';
  checks: {
    database: 'ok' | 'fail';
    /** True after SIGTERM: the server is ending sessions and will stop. */
    draining: boolean;
  };
}

/** Upper-case error codes counted by the metrics registry (server-sent codes only). */
export type MetricsErrorCounts = Partial<Record<ErrorCode, number>>;

/**
 * GET /api/metrics (loopback without proxy headers, or Bearer METRICS_TOKEN). Counters since process start unless
 * stated. Never contains user ids, session ids, emails, IP addresses or meeting text.
 */
export interface MetricsResponse {
  schemaVersion: 1;
  generatedAt: IsoDateString;
  version: string;
  uptimeSec: number;
  sessions: {
    /** Gauges: in-memory sessions by state. */
    active: number;
    detached: number;
    ending: number;
    startedTotal: number;
    resumedTotal: number;
    /** Ended sessions by EndReason. */
    endedTotal: Record<string, number>;
    /** Refused session.start by error code (SESSION_LIMIT_REACHED, USAGE_LIMIT_REACHED, CAPACITY_REACHED, …). */
    refusedTotal: MetricsErrorCounts;
  };
  ws: {
    connections: number;
    /** Upgrades refused, by reason. */
    rejectedTotal: { origin: number; perIp: number; unauthenticated: number; draining: number };
  };
  /** Over the last PIPELINE_SAMPLE_WINDOW translation.final messages of all sessions. Null without samples. */
  pipelineMs: { p50: number | null; p95: number | null; samples: number; window: number };
  stt: {
    reconnectsTotal: number;
    downTotal: number;
    /** Post-meeting speaker passes (ARCHITECTURE §17.13) by outcome since start. Absent on older servers. */
    postDiarization?: { okTotal: number; failedTotal: number; skippedTotal: number };
  };
  translation: { doneTotal: number; failedTotal: number };
  notes: { callsTotal: { live: number; final: number; translation: number }; failedTotal: number };
  /** Error codes sent to clients (WS `error`, translation.failed, notes failures). */
  errorsTotal: MetricsErrorCounts;
  http: { requestsTotal: number; byStatusClass: { '2xx': number; '3xx': number; '4xx': number; '5xx': number } };
  cost: {
    /** Current UTC day, YYYY-MM-DD. */
    day: string;
    estimateUsd: number;
    /** DAILY_COST_LIMIT_USD; null = guard off. */
    limitUsd: number | null;
    limitReached: boolean;
    sttMinutesToday: number;
  };
  process: { rssBytes: number; heapUsedBytes: number; eventLoopDelayP95Ms: number | null };
}

/** GET /api/config — everything the UI needs to render the setup screen. */
export interface ConfigResponse {
  /** Newest version the server speaks (a v3 server reports LATEST_PROTOCOL_VERSION). */
  protocolVersion: ProtocolVersion;
  /** Versions this server accepts. Absent on v2-only servers. */
  supportedProtocolVersions?: ProtocolVersion[];
  languages: readonly LanguageInfo[];
  defaults: {
    sourceLanguage: LanguageCode;
    targetLanguage: LanguageCode;
    bidirectional: boolean;
    /** = DEFAULT_NOTES_LANGUAGE; the UI applies the §12.3 rule with it. */
    notesLanguage: LanguageCode;
  };
  audio: AudioFormat & { frameDurationMs: number };
  features: {
    translatePartials: boolean;
    liveNotes: boolean;
    /** Server default (DIARIZATION); v3 clients may override it per session. */
    diarization?: boolean;
    /** The server accepts `meeting.participants` / `meeting.speaking` (v3) and attributes segments with them (§16.5). */
    platformSpeakers?: boolean;
  };
  limits: { maxSessionMinutes: number; resumeGraceMs: number; liveNotesIntervalMs: number };
  services: ServiceModes;
}

/** GET /api/sessions/:id */
export interface SessionInfoResponse {
  sessionId: SessionId;
  state: SessionState;
  config: SessionConfig;
  startedAt: IsoDateString;
  endedAt: IsoDateString | null;
  durationMs: number;
  segmentCount: number;
  notes: NotesInfo;
  downloads: TranscriptDownloads;
  /** Recording consent recorded at start (ARCHITECTURE §16); null when none was given. */
  consent?: ConsentRecord | null;
  /**
   * Display title (ARCHITECTURE §20.8): the user's title, else the notes title, else null.
   * Absent when the server runs with STORAGE_BACKEND=files.
   */
  title?: string | null;
}

/** GET /api/sessions/:id/notes (JSON). Always HTTP 200 for an existing session. */
export interface NotesResponse {
  notes: NotesInfo;
  /** Ready final variants, NotesInfo.variants order. */
  finalNotes: MeetingNotes[];
  /** Latest live draft; kept after the meeting (fallback when the final notes failed). */
  liveNotes: MeetingNotes | null;
}

/** POST /api/sessions/:id/notes and POST /api/sessions/:id/notes/:lang. */
export interface NotesRequestAccepted {
  notes: NotesInfo;
}

/** `lang` query parameter of GET /api/sessions/:id/notes?format=md. */
export type NotesDownloadLanguage = LanguageCode | 'all';

export type TranscriptFormat = 'md' | 'txt';

/** GET /api/sessions/:id/segments: final segments in `index` order, as stored (translation and v3 speakerId included). */
export interface SegmentsResponse {
  segments: TranscriptSegment[];
}

/* ---- Speakers REST (v3, ARCHITECTURE §17.5) ---- */

/** GET /api/sessions/:id/speakers — all speakers incl. merged ones, ordinal order. */
export interface SpeakersResponse {
  speakers: Speaker[];
}

/** PATCH /api/sessions/:id/speakers/:speakerId. null = reset to the automatic name. */
export interface SpeakerRenameRequest {
  displayName: string | null;
}

/** POST /api/sessions/:id/speakers/merge. Permanent (no un-merge). */
export interface SpeakerMergeRequest {
  from: SpeakerId[];
  into: SpeakerId;
}

/** 200 body of PATCH and merge. notesStale: final notes exist and were generated with the old names. */
export interface SpeakersChangedResponse {
  speakers: Speaker[];
  notesStale: boolean;
}

/* ---- Glossary (ARCHITECTURE §22.2, issue #10) ---- */

/** Limits (code points after trimming). A translation is limited like a term. */
export const MAX_GLOSSARY_ENTRIES = 500;
export const MAX_GLOSSARY_TERM_LENGTH = 100;
export const MAX_GLOSSARY_NOTE_LENGTH = 200;
export const MAX_GLOSSARY_NAME_LENGTH = 80;
export const MAX_GLOSSARIES_PER_USER = 20;
/** Entries sent to the model per call (translator and notes). */
export const MAX_GLOSSARY_MATCHES = 20;

export interface GlossaryEntry {
  /** The term as the speakers say it. 1–100 characters. */
  term: string;
  /** Required spelling per language (at least one, unless `doNotTranslate`). */
  translations: Partial<Record<LanguageCode, string>>;
  /** Keep the term unchanged in every language (product names). Wins over `translations`. */
  doNotTranslate?: boolean;
  /** Context for the model, at most 200 characters. */
  note?: string;
}

export interface Glossary {
  id: string;
  /** Account id; null in anonymous local mode (AUTH_REQUIRED=false). */
  ownerId: string | null;
  name: string;
  entries: GlossaryEntry[];
  createdAt: IsoDateString;
  updatedAt: IsoDateString;
}

export interface GlossarySummary {
  id: string;
  name: string;
  entryCount: number;
  createdAt: IsoDateString;
  updatedAt: IsoDateString;
}

/** POST /api/glossaries and PUT /api/glossaries/:id: send `entries` or `csv` (exactly one). */
export interface GlossaryWriteRequest {
  name: string;
  entries?: GlossaryEntry[];
  /** CSV text with a header row (term, language codes, doNotTranslate, note). */
  csv?: string;
}

/** GET /api/glossaries */
export interface GlossariesResponse {
  glossaries: GlossarySummary[];
}

/** 200/201 body of GET, POST and PUT of one glossary. */
export interface GlossaryResponse {
  glossary: Glossary;
}

/** One matched glossary entry as the model sees it, already limited to the call's target language. */
export interface GlossaryHit {
  term: string;
  /** Required spelling in the target language; absent for `doNotTranslate`. */
  translation?: string;
  doNotTranslate?: boolean;
  note?: string;
}

/* ---- Past meetings, search, deletion, account data (ARCHITECTURE §20, issue #6) ---- */

/** Max length of a user-set meeting title (code points, after trimming and collapsing whitespace). Min is 1. */
export const MAX_SESSION_TITLE_LENGTH = 120;
/** GET /api/sessions: default and max `limit`. */
export const SESSION_LIST_DEFAULT_LIMIT = 20;
export const SESSION_LIST_MAX_LIMIT = 100;
/** GET /api/sessions/search: default and max `limit`, max length of `q` (code points, after trimming). */
export const SEARCH_DEFAULT_LIMIT = 20;
export const SEARCH_MAX_LIMIT = 50;
export const MAX_SEARCH_QUERY_LENGTH = 200;

/** One row of the past-meetings list (GET /api/sessions). */
export interface SessionListItem {
  sessionId: SessionId;
  /** Display title: the user's title, else the primary final notes title, else any ready final title, else the live draft title, else null. */
  title: string | null;
  /** True when `title` was set by the user (PATCH /api/sessions/:id). */
  customTitle: boolean;
  /** As GET /api/sessions/:id reports it (a session that died with the server is "failed"). */
  state: SessionState;
  startedAt: IsoDateString;
  endedAt: IsoDateString | null;
  durationMs: number;
  sourceLanguage: LanguageCode;
  targetLanguage: LanguageCode;
  bidirectional: boolean;
  notesLanguages: LanguageCode[];
  segmentCount: number;
  /** Status of the primary final notes (variants[0]). */
  notesStatus: NotesStatus;
  /** Current names of the active speakers (roots referenced by at least one segment), ordinal order, at most 20. */
  speakerNames: string[];
}

/** GET /api/sessions?cursor&limit&from&to&language. Newest first. */
export interface SessionListResponse {
  items: SessionListItem[];
  /** Opaque; pass as `cursor` for the next page. Null on the last page. */
  nextCursor: string | null;
}

/** What a search hit matched: an original segment, its translation, a notes item, or the user-set title. */
export type SearchHitKind = 'segment' | 'translation' | 'notes' | 'title';
/** For `kind: "notes"`: which part of the notes matched. */
export type SearchNotesField = 'title' | 'overview' | 'keyPoint' | 'decision' | 'actionItem' | 'openQuestion';

/** One hit of GET /api/sessions/search. */
export interface SearchHit {
  sessionId: SessionId;
  /** Display title of the meeting (same rule as SessionListItem.title). */
  sessionTitle: string | null;
  sessionStartedAt: IsoDateString;
  kind: SearchHitKind;
  /** segment/translation: the segment; notes: the first source segment of the item (null when none); title: null. */
  segmentId: SegmentId | null;
  /** Session-timeline ms of `segmentId` (null when segmentId is null). */
  startMs: number | null;
  /** Language of the matched text (segment language, translation language or notes language); null when unknown or for titles. */
  language: LanguageCode | null;
  /** Only for kind "notes"; null otherwise. */
  notesField: SearchNotesField | null;
  /** Plain text excerpt of the matched text (never HTML), at most ~200 characters, "…" where it was cut. */
  snippet: string;
  /** Ranges to highlight in `snippet`: [start, end) in UTF-16 code units, ascending, non-overlapping, at most 10. */
  highlights: Array<[start: number, end: number]>;
}

/** GET /api/sessions/search?q&cursor&limit. Newest meeting first, then transcript order inside a meeting. */
export interface SearchResponse {
  items: SearchHit[];
  /** Opaque; only valid with the same `q`. Null on the last page. */
  nextCursor: string | null;
}

/** PATCH /api/sessions/:id. A string sets the title (1–120 chars); null removes the user title. */
export interface SessionTitleRequest {
  title: string | null;
}

/** 200 body of PATCH /api/sessions/:id. */
export interface SessionTitleResponse {
  sessionId: SessionId;
  /** Display title after the change (same rule as SessionListItem.title). */
  title: string | null;
  customTitle: boolean;
}

/** DELETE /api/account: the current password confirms the deletion. */
export interface AccountDeleteRequest {
  password: string;
}

/** One meeting in GET /api/account/export. */
export interface AccountExportSession {
  sessionId: SessionId;
  title: string | null;
  customTitle: boolean;
  state: SessionState;
  config: SessionConfig;
  startedAt: IsoDateString;
  endedAt: IsoDateString | null;
  endReason: string | null;
  durationMs: number;
  consent: ConsentRecord | null;
  /** Transcript order, translations included. */
  segments: TranscriptSegment[];
  /** All speakers incl. merged ones (empty without speakers). */
  speakers: Speaker[];
  notes: NotesInfo;
  finalNotes: MeetingNotes[];
  liveNotes: MeetingNotes | null;
  /** Issue #10 (ARCHITECTURE §22.4): the meeting's bookmarks, by time; only present when there are some. */
  bookmarks?: Bookmark[];
}

/** Body of GET /api/account/export (application/json attachment). Everything stored about the account's meetings. */
export interface AccountExportFile {
  schemaVersion: 1;
  exportedAt: IsoDateString;
  account: { id: string; name: string; email: string; createdAt: IsoDateString };
  /** Owned meetings, oldest first. */
  sessions: AccountExportSession[];
  /** Issue #11 (ARCHITECTURE §21.7): usage records of the account (numbers only), oldest first. Absent before #11. */
  usage?: AccountUsageRecord[];
  /** Issue #10 (ARCHITECTURE §22.2): the account's glossaries, oldest first. Absent before #10. */
  glossaries?: Glossary[];
}

/** One per-meeting usage record as exported to its owner (ARCHITECTURE §21.7). No content, numbers only. */
export interface AccountUsageRecord {
  sessionId: SessionId;
  /** UTC day (YYYY-MM-DD) the meeting started. */
  day: string;
  startedAt: IsoDateString;
  /** Audio streamed to speech recognition (ms). */
  sttAudioMs: number;
  translationInputTokens: number;
  translationOutputTokens: number;
  notesInputTokens: number;
  notesOutputTokens: number;
  /** Server-side cost estimate in USD (list prices at the time of use). */
  estimatedCostUsd: number;
}

/* ------------------------------------------------------------------ */
/* 9. Internal provider interfaces (backend <-> speech)                */
/* ------------------------------------------------------------------ */
/*
 * Implemented by the `speech` package (real + mock). Consumed by `backend`.
 * Errors: implementations reject/emit values that satisfy ProviderError
 * (an Error with an ErrorInfo-compatible shape). Use `retryable` to decide
 * whether to reconnect/retry. Implementations NEVER include secrets in messages.
 */

export interface ProviderError extends Error, ErrorInfo {}

/* ---- STT ---- */

export interface SttStreamOptions {
  /** Languages to expect; first is the most likely. Bidirectional: [source, target]. */
  languageHints: LanguageCode[];
  audio: AudioFormat;
  /** Upper bound for end-of-speech detection (Soniox max_endpoint_delay_ms, 500–3000). */
  maxEndpointDelayMs: number;
  /** Opaque id for upstream usage logs (use the sessionId; never user content). */
  clientReferenceId?: string;
  /** v3: ask the provider for speaker labels (Soniox enable_speaker_diarization). Absent = off. */
  diarization?: boolean;
  /** Issue #10 (ARCHITECTURE §22.2): glossary terms as recognition hints (Soniox `context.terms`). Absent/empty = none. */
  terms?: string[];
}

/**
 * Current unfinalized text of the open segment (full text, not a delta),
 * timestamps relative to the START OF THIS STREAM (backend maps to session timeline).
 * Empty text means "no pending speech" (discard the open partial).
 */
export interface SttPartialEvent {
  text: string;
  language: LanguageCode | null;
  startMs: number;
  /** v3: raw provider label of the open segment's majority speaker (e.g. "1"). Stream-scoped. */
  speaker?: string;
}

/**
 * A finalized segment (≈ one sentence). Emitted BEFORE any partial that belongs
 * to the following segment. Timestamps relative to the start of this stream.
 */
export interface SttFinalEvent {
  text: string;
  /** Majority token language; null if unknown or not in LANGUAGE_CODES. */
  language: LanguageCode | null;
  startMs: number;
  endMs: number;
  /** 0..1 average token confidence, null if unavailable. */
  confidence: number | null;
  /** v3: raw provider label of the segment's majority speaker (e.g. "1"). Stream-scoped: a new stream restarts it. */
  speaker?: string;
}

export interface SttCloseEvent {
  /** "completed": end() finished normally. "error": upstream failure (see error). */
  reason: 'completed' | 'error';
  error?: ErrorInfo;
}

export interface SttStreamHandlers {
  onPartial(event: SttPartialEvent): void;
  onFinal(event: SttFinalEvent): void;
  /** Called exactly once per stream; no further events after it. */
  onClose(event: SttCloseEvent): void;
}

/** One upstream STT connection. Not reconnecting by itself — the backend owns reconnect policy. */
export interface SttStream {
  /** Send PCM audio (AudioFormat). Never throws; drops audio if the stream is closed. */
  write(pcm: Uint8Array): void;
  /** Force finalization of pending audio (e.g. before end). Use sparingly (≥ every few seconds). */
  finalize(): void;
  /** Graceful end: finalize, wait for the last final events, then onClose("completed"). Resolves after onClose. */
  end(): Promise<void>;
  /** Immediate close without waiting. onClose is still called (reason "completed" unless already errored). */
  abort(): void;
}

export interface SttProvider {
  /** e.g. "soniox" | "mock". */
  readonly name: string;
  /**
   * Opens a stream. Resolves once audio can be written (upstream connected + configured).
   * Rejects with ProviderError (e.g. STT_AUTH_FAILED, STT_UNAVAILABLE).
   * Keepalive during silence is the implementation's responsibility.
   */
  openStream(options: SttStreamOptions, handlers: SttStreamHandlers): Promise<SttStream>;
}

/* ---- Translation ---- */

export interface TranslationContextLine {
  text: string;
  language: LanguageCode | null;
}

export interface TranslationRequest {
  segmentId: SegmentId;
  text: string;
  /** Null = let the model detect it. */
  sourceLanguage: LanguageCode | null;
  targetLanguage: LanguageCode;
  /** Up to 3 previous FINAL segments (oldest first), for pronouns/terminology only. */
  context: TranslationContextLine[];
  /**
   * Issue #10 (ARCHITECTURE §22.2): glossary entries whose term occurs in the sentence or its context, already limited
   * to the target language (at most MAX_GLOSSARY_MATCHES). Absent or empty = the request is exactly as before.
   */
  glossary?: GlossaryHit[];
}

export interface TranslationResult {
  segmentId: SegmentId;
  text: string;
  targetLanguage: LanguageCode;
  model: string;
  latencyMs: number;
}

export interface TranslateOptions {
  signal?: AbortSignal;
  /** Called with the full text so far while streaming (optional optimisation). */
  onPartial?: (textSoFar: string) => void;
  /**
   * Issue #11 (ARCHITECTURE §21.7): called once per successful API response with token usage (numbers only).
   * Optional for implementations; when it is never called the backend estimates the tokens.
   */
  onUsage?: (usage: NotesUsage) => void;
}

/**
 * Implementations own timeout (TRANSLATION_TIMEOUT_MS) and retry policy (max 1 retry for retryable errors).
 * Rejects with ProviderError: TRANSLATION_TIMEOUT | TRANSLATION_RATE_LIMITED | TRANSLATION_REFUSED |
 * LLM_AUTH_FAILED | TRANSLATION_FAILED.
 */
export interface Translator {
  readonly model: string;
  translate(request: TranslationRequest, options?: TranslateOptions): Promise<TranslationResult>;
}

/* ---- Meeting notes ---- */

export interface NotesRequest {
  sessionId: SessionId;
  /** Primary notes language. */
  language: LanguageCode;
  config: SessionConfig;
  /** All final segments in index order (translations included but not sent to the model). */
  segments: TranscriptSegment[];
  startedAt: IsoDateString;
  endedAt: IsoDateString;
  /**
   * v3: root speakers referenced by `segments` (ordinal order). The backend has already resolved every
   * segment.speakerId to its root. Absent/empty = no speaker attribution (request byte-identical to v2).
   */
  speakers?: Speaker[];
  /** Issue #10 (ARCHITECTURE §22.2): glossary entries found in the transcript, for `language`. Absent/empty = none. */
  glossary?: GlossaryHit[];
  /** Issue #10 (ARCHITECTURE §22.4): the user's bookmarks, by `atMs`. Absent/empty = request unchanged. */
  bookmarks?: Bookmark[];
}

export interface LiveNotesRequest {
  sessionId: SessionId;
  language: LanguageCode;
  config: SessionConfig;
  /** All final segments so far, index order. Only the uncovered tail (+ ≤ 3 context lines) goes to the model. */
  segments: TranscriptSegment[];
  /** Previous draft (null for the first update). Segments with index < previous.coveredSegmentCount are covered. */
  previous: MeetingNotes | null;
  startedAt: IsoDateString;
  /** v3: same rule as NotesRequest.speakers; speaker ids in `previous` are resolved to roots too. */
  speakers?: Speaker[];
  /** Issue #10 (ARCHITECTURE §22.2): glossary entries found in the sent lines, for `language`. Absent/empty = none. */
  glossary?: GlossaryHit[];
  /** Issue #10 (ARCHITECTURE §22.4): the user's bookmarks, by `atMs`; added to the draft in code (the model does not see them). */
  bookmarks?: Bookmark[];
}

export interface NotesTranslationRequest {
  /** Final, generated notes (the primary). */
  notes: MeetingNotes;
  targetLanguage: LanguageCode;
  /** Issue #10 (ARCHITECTURE §22.2): glossary entries found in the notes text, for `targetLanguage`. Absent/empty = none. */
  glossary?: GlossaryHit[];
}

export interface NotesUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface NotesCallOptions {
  signal?: AbortSignal;
  /** Called once per successful API response with token usage (numbers only; for cost logging). */
  onUsage?: (usage: NotesUsage) => void;
}

/**
 * Final notes (kind "final", origin "generated"). Owns its timeout and 1 automatic retry (not for timeouts).
 * Rejects with ProviderError: TRANSCRIPT_EMPTY | NOTES_TIMEOUT | NOTES_REFUSED | LLM_AUTH_FAILED | NOTES_FAILED.
 */
export interface NotesGenerator {
  readonly model: string;
  generate(request: NotesRequest, options?: NotesCallOptions): Promise<MeetingNotes>;
}

/**
 * Live drafts (kind "live"). No automatic retry (the next interval is the retry).
 * Rejects with ProviderError: NOTES_TIMEOUT | NOTES_REFUSED | LLM_AUTH_FAILED | NOTES_FAILED.
 */
export interface LiveNotesUpdater {
  readonly model: string;
  update(request: LiveNotesRequest, options?: NotesCallOptions): Promise<MeetingNotes>;
}

/**
 * Translates final notes (result: origin "translated"; structure, owners' names, ISO dates and sourceSegmentIds copied).
 * 1 automatic retry for retryable errors.
 * Rejects with ProviderError: NOTES_TIMEOUT | NOTES_REFUSED | LLM_AUTH_FAILED | NOTES_TRANSLATION_FAILED.
 */
export interface NotesTranslator {
  readonly model: string;
  translateNotes(request: NotesTranslationRequest, options?: NotesCallOptions): Promise<MeetingNotes>;
}

/* ---- Factory (exported by the speech package) ---- */

/* ---- Post-meeting speaker pass (ARCHITECTURE §17.13) ---- */

export interface PostDiarizationRequest {
  /**
   * Absolute path of the session audio kept for this pass: raw PCM in AUDIO_FORMAT (16 kHz, mono, s16le), no header.
   * Byte 0 is session-timeline ms 0 (32 bytes per ms), so token times are session ms without any mapping.
   */
  audioPath: string;
  /** Length of that audio in ms (file size / 32). */
  audioMs: number;
  /** Same hints as the live stream. */
  languageHints: LanguageCode[];
  /** Shown in the provider's usage logs (the session id). */
  clientReferenceId?: string;
}

/** One provider token with a speaker label (text is not passed on: only times and labels are needed). */
export interface PostDiarizationToken {
  startMs: number;
  endMs: number;
  /** Raw provider label ("1", "2", ...), scoped to this one transcription. */
  speaker: string;
}

export interface PostDiarizationResult {
  /** Labelled tokens in time order. */
  tokens: PostDiarizationToken[];
  /** Audio length the provider reports (billing), or null when it reports none. */
  audioMs: number | null;
}

/**
 * Speaker labels for a whole recording (file transcription with diarization). The implementation uploads the
 * audio, waits for the result and deletes everything it created at the provider, also on failure or abort.
 * Rejects with ProviderError: STT_AUTH_FAILED | STT_QUOTA_EXCEEDED | STT_RATE_LIMITED | STT_BAD_REQUEST |
 * STT_UNAVAILABLE | STT_STREAM_DROPPED (aborted: rejects with the signal's reason or an AbortError).
 */
export interface PostDiarizeOptions {
  signal?: AbortSignal;
  onUploaded?: () => void;
}

export interface PostDiarizer {
  readonly provider: string;
  readonly model: string;
  /** `onUploaded` runs once the provider holds the audio (the caller may delete its local copy then). */
  diarize(request: PostDiarizationRequest, options?: PostDiarizeOptions): Promise<PostDiarizationResult>;
}

export interface SpeechServices {
  stt: SttProvider;
  translator: Translator;
  notes: NotesGenerator;
  liveNotes: LiveNotesUpdater;
  notesTranslator: NotesTranslator;
  modes: ServiceModes;
  /** Present only with a real speech key (never in mock mode): the post-meeting speaker pass (§17.13). */
  postDiarizer?: PostDiarizer;
}

/**
 * Signature of `createSpeechServices` exported from "@p01/speech".
 * Picks real vs mock per service: MOCK_MODE=true -> all mock; otherwise a service
 * is mock iff its key (SONIOX_API_KEY / ANTHROPIC_API_KEY) is missing.
 */
export type CreateSpeechServices = (env: Readonly<Record<string, string | undefined>>) => SpeechServices;

/* ------------------------------------------------------------------ */
/* 10. Mock mode / fault injection                                     */
/* ------------------------------------------------------------------ */

/**
 * Parsed from env MOCK_FAULTS (JSON), e.g. MOCK_FAULTS='{"sttDropAfterMs":5000}'.
 * Only honoured by mock implementations. Used by qa integration tests.
 */
export interface MockFaults {
  /** Mock STT stream closes with STT_STREAM_DROPPED after this much audio (ms). */
  sttDropAfterMs?: number;
  /** Mock STT openStream rejects with this code (e.g. "STT_AUTH_FAILED"). */
  sttOpenError?: ErrorCode;
  /** Every Nth translation fails with TRANSLATION_FAILED (retryable). */
  translateFailEvery?: number;
  /** Every Nth translation fails with TRANSLATION_REFUSED (non-retryable). */
  translateRefuseEvery?: number;
  /** Artificial translation delay (ms). */
  translateDelayMs?: number;
  /** Final notes generator rejects with this code (e.g. "NOTES_FAILED"). */
  notesError?: ErrorCode;
  /** Artificial final-notes delay (ms); lets tests observe the draft while final notes are pending. */
  notesDelayMs?: number;
  /** Every live update rejects with this code. */
  liveNotesError?: ErrorCode;
  /** Every Nth live update fails with NOTES_FAILED (retryable). */
  liveNotesFailEvery?: number;
  /** Notes translator rejects with this code (e.g. "NOTES_TRANSLATION_FAILED"). */
  notesTranslateError?: ErrorCode;
  /**
   * With diarization: every Nth sentence of a mock stream shows the OTHER speaker's label in the first half of its
   * partials; its final carries the true label (models Soniox labels that switch before they settle).
   */
  sttSpeakerFlipEvery?: number;
}

/* ------------------------------------------------------------------ */
/* 11. Server-side export (ARCHITECTURE §13)                           */
/* ------------------------------------------------------------------ */

/** `format` query value of `GET /api/sessions/:id/export` (ARCHITECTURE §13.1). */
export type ExportFormat = 'pdf' | 'docx' | 'zip';

/** Parts of a meeting that can be exported; `include` query value (ARCHITECTURE §13.1). */
export type ExportInclude = 'notes' | 'transcript';

/** `preset` query value; only valid with `format=zip` (ARCHITECTURE §13.5). */
export type ExportPreset = 'notebooklm';

/** Content of `metadata.json` inside the NotebookLM ZIP (ARCHITECTURE §13.5). */
export interface ExportBundleMetadata {
  schemaVersion: 1;
  sessionId: string;
  /** ISO 8601. */
  startedAt: string;
  /** ISO 8601, or null while the session has not ended. */
  endedAt: string | null;
  durationMs: number;
  /** Session languages (source, target), unique. */
  languages: LanguageCode[];
  /** Languages whose notes are actually included in the bundle. */
  notesLanguages: LanguageCode[];
  /** Current speaker display names (§17); empty without speakers. */
  speakers: string[];
  appVersion: string;
}
