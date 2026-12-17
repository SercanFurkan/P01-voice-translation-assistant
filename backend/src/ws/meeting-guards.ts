import {
  MAX_MEETING_PARTICIPANTS,
  MAX_PARTICIPANT_ID_LENGTH,
  MAX_PARTICIPANT_NAME_LENGTH,
  MAX_SPEAKER_NAME_LENGTH,
  MAX_SPEAKING_EDGES_PER_MESSAGE,
  MEETING_PLATFORMS,
  type MeetingParticipant,
  type MeetingParticipantsMessage,
  type MeetingPlatform,
  type MeetingSpeakingMessage,
  type SpeakingEdge,
} from '@p01/shared';
import { normalizeSpeakerName } from '../speakers/names';

/*
 * Shape checks of the v3 meeting platform messages (ARCHITECTURE §16.5). The meeting page is untrusted input
 * (other people choose their display names), so names are cleaned here once, with the speaker-name rules.
 * Error messages never contain a name.
 */

/** Latest session-timeline ms accepted (24 h): anything above is not a timestamp of this meeting. */
const MAX_AT_MS = 24 * 3_600_000;
/** Control (Cc) and format (Cf: bidi controls and marks, zero-width characters, ...) characters. */
const INVISIBLE = /[\p{Cc}\p{Cf}]/gu;

export type MeetingParse<T> = { ok: true; message: T } | { ok: false; message: string };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isPlatform(v: unknown): v is MeetingPlatform {
  return (MEETING_PLATFORMS as readonly unknown[]).includes(v);
}

function isAt(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= MAX_AT_MS;
}

/** Participant id: invisible characters removed, trimmed, 1..128 characters; null otherwise. */
export function cleanPid(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const pid = raw.replace(INVISIBLE, '').trim();
  return pid !== '' && pid.length <= MAX_PARTICIPANT_ID_LENGTH ? pid : null;
}

/**
 * Display name: control, bidi and other invisible characters removed, whitespace collapsed, cut to the speaker-name
 * limit (60 code points), then the speaker-name rules (`normalizeSpeakerName`). '' when nothing usable is left.
 */
export function cleanParticipantName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const stripped = raw.replace(/\s+/gu, ' ').replace(INVISIBLE, '').replace(/\s+/gu, ' ').trim();
  const cut = Array.from(stripped).slice(0, MAX_SPEAKER_NAME_LENGTH).join('').trim();
  if (cut === '') return '';
  const check = normalizeSpeakerName(cut);
  return check.ok ? check.name : '';
}

export function parseMeetingParticipants(raw: Record<string, unknown>): MeetingParse<MeetingParticipantsMessage> {
  if (!isPlatform(raw.platform)) return { ok: false, message: 'meeting.participants.platform must be meet, teams or zoom.' };
  if (!isAt(raw.at)) return { ok: false, message: 'meeting.participants.at must be a number of ms >= 0.' };
  if (!Array.isArray(raw.participants) || raw.participants.length > MAX_MEETING_PARTICIPANTS) {
    return { ok: false, message: `meeting.participants.participants must be an array of at most ${MAX_MEETING_PARTICIPANTS}.` };
  }
  const byPid = new Map<string, MeetingParticipant>();
  for (const entry of raw.participants) {
    if (!isRecord(entry)) return { ok: false, message: 'meeting.participants: every participant must be an object.' };
    const pid = cleanPid(entry.pid);
    if (pid === null) return { ok: false, message: `meeting.participants: pid must be 1 to ${MAX_PARTICIPANT_ID_LENGTH} characters.` };
    if (typeof entry.name !== 'string' || entry.name.length > MAX_PARTICIPANT_NAME_LENGTH * 4) {
      return { ok: false, message: `meeting.participants: name must be a string of at most ${MAX_PARTICIPANT_NAME_LENGTH} characters.` };
    }
    if (typeof entry.isSelf !== 'boolean') return { ok: false, message: 'meeting.participants: isSelf must be a boolean.' };
    byPid.set(pid, { pid, name: cleanParticipantName(entry.name), isSelf: entry.isSelf }); // a repeated pid: last wins
  }
  return { ok: true, message: { type: 'meeting.participants', platform: raw.platform, at: raw.at, participants: [...byPid.values()] } };
}

export function parseMeetingSpeaking(raw: Record<string, unknown>): MeetingParse<MeetingSpeakingMessage> {
  if (!isPlatform(raw.platform)) return { ok: false, message: 'meeting.speaking.platform must be meet, teams or zoom.' };
  if (!Array.isArray(raw.events) || raw.events.length === 0 || raw.events.length > MAX_SPEAKING_EDGES_PER_MESSAGE) {
    return { ok: false, message: `meeting.speaking.events must be an array of 1 to ${MAX_SPEAKING_EDGES_PER_MESSAGE} edges.` };
  }
  const events: SpeakingEdge[] = [];
  for (const entry of raw.events) {
    if (!isRecord(entry)) return { ok: false, message: 'meeting.speaking: every edge must be an object.' };
    const pid = cleanPid(entry.pid);
    if (pid === null) return { ok: false, message: `meeting.speaking: pid must be 1 to ${MAX_PARTICIPANT_ID_LENGTH} characters.` };
    if (typeof entry.speaking !== 'boolean') return { ok: false, message: 'meeting.speaking: speaking must be a boolean.' };
    if (!isAt(entry.at)) return { ok: false, message: 'meeting.speaking: at must be a number of ms >= 0.' };
    events.push({ pid, speaking: entry.speaking, at: entry.at });
  }
  return { ok: true, message: { type: 'meeting.speaking', platform: raw.platform, events } };
}

/**
 * Per-connection budget for meeting messages: the extension sends at most ~4 per second (500 ms batches and a 500 ms
 * roster debounce). Beyond `max` per `windowMs` messages are dropped.
 */
export class MeetingMessageBudget {
  private windowStart = -Infinity;
  private count = 0;
  constructor(
    private readonly max = 20,
    private readonly windowMs = 1000,
    private readonly now: () => number = Date.now,
  ) {}

  /** 'ok', 'dropped' (over budget) or 'first_drop' (over budget, first time in this window: tell the client once). */
  take(): 'ok' | 'dropped' | 'first_drop' {
    const t = this.now();
    if (t - this.windowStart >= this.windowMs) {
      this.windowStart = t;
      this.count = 0;
    }
    this.count++;
    if (this.count <= this.max) return 'ok';
    return this.count === this.max + 1 ? 'first_drop' : 'dropped';
  }
}
