/**
 * Google Meet speaker signal: wire contract and extension-internal messages (issue #3 phase A).
 *
 * Client -> server messages (protocol v3 only, sent over the live WebSocket) are fixed by the lead. They live here,
 * not in `@p01/shared`, until the backend implements its side; then they can move to shared unchanged.
 *
 * Privacy: participant names are only ever sent to the user's own backend and shown in the user's own side panel.
 * They are never logged. Debug logs use the (opaque) participant id only.
 */

export type MeetingPlatform = 'meet' | 'teams' | 'zoom';
export const MEETING_PLATFORMS: readonly MeetingPlatform[] = ['meet', 'teams', 'zoom'];

/** Hard limits of the contract. */
export const MAX_PARTICIPANTS = 50;
export const MAX_NAME_LENGTH = 80;
export const MAX_PID_LENGTH = 128;
export const MAX_EDGES_PER_MESSAGE = 100;
/** Speaking edges are batched for at most this long before they are sent. */
export const EDGE_BATCH_MS = 500;
/** A participants change must be stable this long before it is sent. */
export const PARTICIPANTS_DEBOUNCE_MS = 500;

export interface MeetParticipant {
  /** Stable opaque id from Meet's DOM (a data attribute). Never a name. */
  pid: string;
  name: string;
  isSelf: boolean;
}

/** Full replace of the roster. `at` = session audio timeline, ms. */
export interface MeetParticipantsMessage {
  type: 'meeting.participants';
  platform: MeetingPlatform;
  at: number;
  participants: MeetParticipant[];
}

export interface SpeakingEdge {
  pid: string;
  speaking: boolean;
  /** Session audio timeline ms on the wire; wall-clock ms between the content script and the offscreen document. */
  at: number;
}

export interface MeetSpeakingMessage {
  type: 'meeting.speaking';
  platform: MeetingPlatform;
  events: SpeakingEdge[];
}

/** What the extension may send to the server for a meeting platform. Only if `features.platformSpeakers === true`. */
export type MeetClientMessage = MeetParticipantsMessage | MeetSpeakingMessage;

/* ---- inside the extension ---- */

/** Content script -> offscreen document. Timestamps are wall-clock (`Date.now()`); the offscreen side converts. */
export type MeetSignal =
  | { kind: 'participants'; platform: MeetingPlatform; at: number; participants: MeetParticipant[] }
  | { kind: 'speaking'; platform: MeetingPlatform; events: SpeakingEdge[] };

export interface MeetSignalEnvelope {
  target: 'offscreen';
  type: 'speakers.signal';
  signal: MeetSignal;
}

/** Service worker -> content script: a capture of this tab started or ended (signals flow only while active). */
export interface MeetCaptureCommand {
  type: 'speakers.capture';
  active: boolean;
}

/** Side panel -> content script (answered with a MeetStatus). */
export interface MeetStatusRequest {
  type: 'speakers.status.get';
}

/** What the side panel shows. The names stay on this device (panel only). */
export interface MeetStatus {
  /** Which platform adapter reads this tab (null = not on a call page). */
  platform: MeetingPlatform | null;
  /** The tab is on a call URL and the tracker runs. */
  inCall: boolean;
  participants: number;
  /** Display names of everyone Meet shows as speaking right now (debounced). */
  speaking: string[];
  /** Strategy ids that currently produce a signal (diagnostics, no names). */
  strategies: string[];
  /** Milliseconds since the last tick that saw at least one participant tile (null = never). */
  signalAgeMs: number | null;
}

/* ---- sanitising (the Meet page is untrusted input: other people choose their display names) ---- */

/** Control (Cc) and format (Cf: bidi marks, zero-width characters, ...) characters. */
const INVISIBLE = /[\p{Cc}\p{Cf}]/gu;

/**
 * Display name as the contract wants it: invisible/control/bidi characters removed, whitespace collapsed, trimmed,
 * at most MAX_NAME_LENGTH characters (code points, never cutting a surrogate pair). Empty string if nothing is left.
 */
export function sanitizeName(raw: string | null | undefined): string {
  if (!raw) return '';
  // \s covers every Unicode space and line separator; collapse before removing invisibles, then collapse again.
  const cleaned = raw.replace(/\s+/gu, ' ').replace(INVISIBLE, '').replace(/\s+/gu, ' ').trim();
  const chars = Array.from(cleaned);
  return chars.length > MAX_NAME_LENGTH ? chars.slice(0, MAX_NAME_LENGTH).join('').trim() : cleaned;
}

/** Participant id: trimmed, printable, bounded. Null if empty. */
export function sanitizePid(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const pid = raw.replace(INVISIBLE, '').trim();
  if (!pid || pid.length > MAX_PID_LENGTH) return null;
  return pid;
}

/** `https://meet.google.com/abc-defg-hij` (not the landing page, not `/lookup/...`). */
export function isMeetCallUrl(href: string): boolean {
  let u: URL;
  try {
    u = new URL(href);
  } catch {
    return false;
  }
  return u.protocol === 'https:' && u.hostname === 'meet.google.com' && /^\/[a-z]{3}-[a-z]{4}-[a-z]{3}(?:\/|$)/.test(u.pathname);
}

/**
 * Last 4 characters of a pid for debug logs: enough to tell two people apart in one call, too little to rebuild an id
 * (name-derived ids are 8 hex characters, so a log never holds a whole hash).
 */
export function shortPid(pid: string): string {
  return pid.length <= 4 ? pid : `…${pid.slice(-4)}`;
}

/** Runtime check of a signal received over `chrome.runtime` (defence in depth, not trust). */
export function isMeetSignalEnvelope(raw: unknown): raw is MeetSignalEnvelope {
  if (typeof raw !== 'object' || raw === null) return false;
  const m = raw as { target?: unknown; type?: unknown; signal?: unknown };
  if (m.target !== 'offscreen' || m.type !== 'speakers.signal') return false;
  const s = m.signal as { kind?: unknown; platform?: unknown } | null;
  return (
    typeof s === 'object' && s !== null && (s.kind === 'participants' || s.kind === 'speaking') &&
    (MEETING_PLATFORMS as readonly unknown[]).includes(s.platform)
  );
}
