import {
  AUDIO_FORMAT,
  LANGUAGE_CODES,
  MAX_TEXT_MESSAGE_BYTES,
  SUPPORTED_PROTOCOL_VERSIONS,
  type AudioSourceKind,
  type ClientMessageV3,
  type ErrorInfo,
  type LanguageCode,
  type ProtocolVersion,
} from '@p01/shared';
import { isBookmarkClientId, isBookmarkTime, parseBookmarkNote } from '../bookmarks/service';
import { errorInfo } from '../errors';
import { isValidConsent } from '../consent/notices';
import { resolveNotesLanguages } from '../session/notes-languages';
import { checkExtraTargetLanguages } from '../session/translation-direction';
import { checkLevelsShape } from '../speakers/levels';
import { parseMeetingParticipants, parseMeetingSpeaking } from './meeting-guards';

export type ParseResult =
  | { ok: true; message: ClientMessageV3 }
  | { ok: false; fatal: boolean; error: ErrorInfo };

const MAX_ID_LENGTH = 200;
const MAX_TOKEN_LENGTH = 512;

function fail(code: ErrorInfo['code'], message: string, fatal = false): ParseResult {
  return { ok: false, fatal, error: errorInfo(code, message) };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isLanguage(v: unknown): v is LanguageCode {
  return typeof v === 'string' && (LANGUAGE_CODES as readonly string[]).includes(v);
}

const UNSUPPORTED_VERSION_MESSAGE = 'Unsupported protocol version; server speaks 2 and 3.';

function isProtocolVersion(v: unknown): v is ProtocolVersion {
  return (SUPPORTED_PROTOCOL_VERSIONS as readonly unknown[]).includes(v);
}

function isShortString(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= MAX_ID_LENGTH;
}

/**
 * Parse and validate one JSON text frame from the client.
 *
 * Failure classes:
 *  - unparseable JSON / oversized frame                 -> fatal INVALID_MESSAGE
 *  - well-formed JSON with a wrong shape                -> non-fatal INVALID_MESSAGE
 *  - session.start/resume with a protocolVersion other than 2 or 3 -> fatal UNSUPPORTED_PROTOCOL_VERSION
 *  - session.start config.diarization that is not a boolean (v3 only; ignored on v2) -> non-fatal INVALID_MESSAGE
 *  - session.start with unknown/identical languages     -> fatal UNSUPPORTED_LANGUAGE
 *  - session.start with invalid notesLanguages          -> fatal UNSUPPORTED_LANGUAGE (§12.3)
 *  - session.start with another audio format            -> fatal INVALID_AUDIO_FORMAT
 *  - auth without a usable token string                 -> fatal UNAUTHENTICATED (§14.5)
 *  - audio.levels on a v2 connection or with a bad shape -> non-fatal INVALID_MESSAGE (§17.7)
 *  - moment.mark on a v2 connection, with a bad clientId, atMs or note -> non-fatal INVALID_MESSAGE (§22.4)
 *  - meeting.participants / meeting.speaking on a v2 connection or with a bad shape -> non-fatal INVALID_MESSAGE (§16.5)
 *  - session.start config.glossaryId that is not a non-empty string (v3 only; ignored on v2) -> non-fatal INVALID_MESSAGE
 *    (an unknown or foreign id is checked by the session manager: fatal NOT_FOUND, §22.2)
 *  - session.start config.extraTargetLanguages not an array of strings (v3 only; ignored on v2) -> non-fatal INVALID_MESSAGE;
 *    a duplicate, more than MAX_TARGET_LANGUAGES - 1, an unknown code or the source/target language -> fatal
 *    UNSUPPORTED_LANGUAGE (§22.1)
 *
 * `version` is the protocol version of the connection (2 until a session started as v3).
 */
export function parseClientMessage(text: string, version: ProtocolVersion = 2): ParseResult {
  if (Buffer.byteLength(text, 'utf8') > MAX_TEXT_MESSAGE_BYTES) {
    return fail('INVALID_MESSAGE', 'Message too large.', true);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return fail('INVALID_MESSAGE', 'Message is not valid JSON.', true);
  }
  if (!isRecord(raw) || typeof raw.type !== 'string') {
    return fail('INVALID_MESSAGE', 'Message must be an object with a string "type".');
  }

  switch (raw.type) {
    case 'ping':
      if (typeof raw.t !== 'number' || !Number.isFinite(raw.t)) return fail('INVALID_MESSAGE', 'ping.t must be a number.');
      return { ok: true, message: { type: 'ping', t: raw.t } };

    case 'session.end':
      return { ok: true, message: { type: 'session.end' } };

    case 'auth':
      // A malformed credential is fatal: the client must not stream as nobody.
      if (typeof raw.token !== 'string' || raw.token.length === 0 || raw.token.length > MAX_TOKEN_LENGTH) {
        return fail('UNAUTHENTICATED', 'auth.token must be a non-empty string.', true);
      }
      return { ok: true, message: { type: 'auth', token: raw.token } };

    case 'translation.retry': {
      if (!isShortString(raw.segmentId)) return fail('INVALID_MESSAGE', 'translation.retry.segmentId must be a string.');
      // v3 only (§22.1); a v2 connection cannot have extra languages, so the key is ignored there.
      if (version === 3 && raw.language !== undefined) {
        if (!isLanguage(raw.language)) return fail('INVALID_MESSAGE', 'translation.retry.language must be a language code.');
        return { ok: true, message: { type: 'translation.retry', segmentId: raw.segmentId, language: raw.language } };
      }
      return { ok: true, message: { type: 'translation.retry', segmentId: raw.segmentId } };
    }

    case 'session.resume': {
      if (!isProtocolVersion(raw.protocolVersion)) {
        return fail('UNSUPPORTED_PROTOCOL_VERSION', UNSUPPORTED_VERSION_MESSAGE, true);
      }
      if (!isShortString(raw.sessionId) || !isShortString(raw.resumeToken)) {
        return fail('INVALID_MESSAGE', 'session.resume needs sessionId and resumeToken strings.');
      }
      return {
        ok: true,
        message: { type: 'session.resume', protocolVersion: raw.protocolVersion, sessionId: raw.sessionId, resumeToken: raw.resumeToken },
      };
    }

    case 'session.start':
      return parseStart(raw);

    case 'audio.levels': {
      // v3 only: on a v2 connection it is as unknown as any other v3 type.
      if (version !== 3) return fail('INVALID_MESSAGE', 'Unknown message type.');
      const bad = checkLevelsShape(raw as { fromMs: unknown; frameMs: unknown; mic: unknown; tab: unknown });
      if (bad) return fail('INVALID_MESSAGE', LEVELS_MESSAGES[bad]);
      return {
        ok: true,
        message: { type: 'audio.levels', fromMs: raw.fromMs as number, frameMs: 100, mic: raw.mic as number[], tab: raw.tab as number[] },
      };
    }

    case 'moment.mark': {
      // v3 only: on a v2 connection it is as unknown as any other v3 type.
      if (version !== 3) return fail('INVALID_MESSAGE', 'Unknown message type.');
      if (!isBookmarkClientId(raw.clientId)) return fail('INVALID_MESSAGE', 'moment.mark.clientId must be 1 to 64 characters of A-Z, a-z, 0-9, _ and -.');
      if (raw.atMs !== undefined && !isBookmarkTime(raw.atMs)) return fail('INVALID_MESSAGE', 'moment.mark.atMs must be an integer >= 0.');
      const note = parseBookmarkNote(raw.note);
      if (!note.ok) return fail('INVALID_MESSAGE', `moment.mark.${note.message}`);
      return {
        ok: true,
        message: {
          type: 'moment.mark',
          clientId: raw.clientId,
          ...(raw.atMs !== undefined ? { atMs: raw.atMs } : {}),
          ...(note.value !== null ? { note: note.value } : {}),
        },
      };
    }

    case 'meeting.participants':
    case 'meeting.speaking': {
      // v3 only (§16.5): on a v2 connection it is as unknown as any other v3 type.
      if (version !== 3) return fail('INVALID_MESSAGE', 'Unknown message type.');
      const parsed = raw.type === 'meeting.participants' ? parseMeetingParticipants(raw) : parseMeetingSpeaking(raw);
      return parsed.ok ? { ok: true, message: parsed.message } : fail('INVALID_MESSAGE', parsed.message);
    }

    default:
      return fail('INVALID_MESSAGE', 'Unknown message type.');
  }
}

const LEVELS_MESSAGES = {
  frame_ms: 'audio.levels.frameMs must be 100.',
  length: 'audio.levels.mic and .tab must be arrays of equal length, 1 to 50 values.',
  range: 'audio.levels values must be integers in [-100, 0].',
  not_int: 'audio.levels.fromMs must be an integer >= 0.',
  order: 'audio.levels.fromMs is before the end of the previous audio.levels message.',
  ahead: 'audio.levels.fromMs is too far ahead of the received audio.',
} as const;

export function levelsRejectionMessage(reason: keyof typeof LEVELS_MESSAGES): string {
  return LEVELS_MESSAGES[reason];
}

function parseStart(raw: Record<string, unknown>): ParseResult {
  if (!isProtocolVersion(raw.protocolVersion)) {
    return fail('UNSUPPORTED_PROTOCOL_VERSION', UNSUPPORTED_VERSION_MESSAGE, true);
  }
  const version = raw.protocolVersion;
  const config = raw.config;
  if (!isRecord(config)) return fail('INVALID_MESSAGE', 'session.start.config must be an object.');
  if (!isRecord(raw.audio)) return fail('INVALID_MESSAGE', 'session.start.audio must be an object.');

  const { sourceLanguage, targetLanguage, bidirectional, notesLanguages, audioSources, consent } = config;
  if (typeof sourceLanguage !== 'string' || typeof targetLanguage !== 'string') {
    return fail('INVALID_MESSAGE', 'config.sourceLanguage and config.targetLanguage must be strings.');
  }
  if (bidirectional !== undefined && typeof bidirectional !== 'boolean') {
    return fail('INVALID_MESSAGE', 'config.bidirectional must be a boolean.');
  }
  if (notesLanguages !== undefined && (!Array.isArray(notesLanguages) || !notesLanguages.every((l) => typeof l === 'string'))) {
    return fail('INVALID_MESSAGE', 'config.notesLanguages must be an array of language codes.');
  }
  // v3 only. A v2 client cannot send it, so on a v2 start the key is ignored whatever it holds.
  const diarization = version === 3 ? config.diarization : undefined;
  if (diarization !== undefined && typeof diarization !== 'boolean') {
    return fail('INVALID_MESSAGE', 'config.diarization must be a boolean.');
  }
  // v3 only, like diarization: ignored on a v2 start.
  const extraRaw = version === 3 ? config.extraTargetLanguages : undefined;
  if (extraRaw !== undefined && (!Array.isArray(extraRaw) || !extraRaw.every((l) => typeof l === 'string'))) {
    return fail('INVALID_MESSAGE', 'config.extraTargetLanguages must be an array of language codes.');
  }
  // v3 only, like diarization: ignored on a v2 start.
  const glossaryId = version === 3 ? config.glossaryId : undefined;
  if (glossaryId !== undefined && !isShortString(glossaryId)) {
    return fail('INVALID_MESSAGE', 'config.glossaryId must be a non-empty string.');
  }
  if (!Array.isArray(audioSources) || audioSources.length > 2 || !audioSources.every((s) => s === 'mic' || s === 'tab')) {
    return fail('INVALID_MESSAGE', 'config.audioSources must be an array of "mic" | "tab".');
  }

  if (!isLanguage(sourceLanguage) || !isLanguage(targetLanguage)) {
    return fail('UNSUPPORTED_LANGUAGE', 'Language not supported.', true);
  }
  if (sourceLanguage === targetLanguage) {
    return fail('UNSUPPORTED_LANGUAGE', 'Source and target language must differ.', true);
  }
  const extra = checkExtraTargetLanguages(extraRaw as string[] | undefined, sourceLanguage, targetLanguage);
  if (!extra.ok) return fail('UNSUPPORTED_LANGUAGE', extra.reason, true);
  // Validated here; the default rule for omitted/empty values is applied when the session config is resolved.
  const notes = resolveNotesLanguages(notesLanguages as string[] | undefined, { sourceLanguage, targetLanguage }, extra.languages);
  if (!notes.ok) return fail('UNSUPPORTED_LANGUAGE', notes.reason, true);

  const audio = raw.audio;
  if (audio.encoding !== AUDIO_FORMAT.encoding || audio.sampleRate !== AUDIO_FORMAT.sampleRate || audio.channels !== AUDIO_FORMAT.channels) {
    return fail('INVALID_AUDIO_FORMAT', 'Audio must be pcm_s16le, 16000 Hz, mono.', true);
  }

  return {
    ok: true,
    message: {
      type: 'session.start',
      protocolVersion: version,
      config: {
        sourceLanguage,
        targetLanguage,
        ...(bidirectional !== undefined ? { bidirectional } : {}),
        ...(notesLanguages !== undefined && (notesLanguages as string[]).length > 0 ? { notesLanguages: notes.languages } : {}),
        audioSources: [...new Set(audioSources as AudioSourceKind[])],
        // An invalid consent is dropped here; the gateway rejects a missing one when REQUIRE_CONSENT=true (§16).
        ...(isValidConsent(consent) ? { consent: { noticeVersion: consent.noticeVersion, method: consent.method, confirmedAt: consent.confirmedAt } } : {}),
        ...(diarization !== undefined ? { diarization } : {}),
        ...(extra.languages.length > 0 ? { extraTargetLanguages: extra.languages } : {}),
        ...(glossaryId !== undefined ? { glossaryId } : {}),
      },
      audio: { ...AUDIO_FORMAT },
    },
  };
}
