import { ERROR_CODES } from '@p01/shared';
import type { ErrorCode, MockFaults } from '@p01/shared';
import { DEFAULT_TURN_GAP_MS } from './stt/soniox/assembler';

export type EnvMap = Readonly<Record<string, string | undefined>>;
export type SummaryEffort = 'low' | 'medium' | 'high';

/** Speech-related settings parsed from the environment. Never log this object: it holds API keys. */
export interface SpeechEnv {
  mockMode: boolean;
  mockFaults: MockFaults;
  sonioxApiKey: string | undefined;
  sonioxModel: string;
  sonioxWsUrl: string;
  /** Model of the post-meeting speaker pass (SONIOX_ASYNC_MODEL, ARCHITECTURE §17.13). */
  sonioxAsyncModel: string;
  /** REST base URL of the Soniox async API (SONIOX_API_URL). */
  sonioxApiUrl: string;
  maxEndpointDelayMs: number;
  /** Soniox `endpoint_sensitivity` (-1..1, STT_ENDPOINT_SENSITIVITY). Undefined = not sent (provider default 0). */
  endpointSensitivity: number | undefined;
  /** Soniox `endpoint_latency_adjustment_level` (0..3, STT_ENDPOINT_LATENCY_LEVEL). Undefined = not sent (default 0). */
  endpointLatencyLevel: number | undefined;
  /** Assembler short-turn pause (STT_TURN_GAP_MS, ARCHITECTURE §17.4). 0 = rule off (old behaviour). */
  turnGapMs: number;
  anthropicApiKey: string | undefined;
  translationModel: string;
  summaryModel: string;
  summaryEffort: SummaryEffort;
  translationTimeoutMs: number;
  /** Final notes timeout (env name kept from v1: SUMMARY_TIMEOUT_MS). */
  summaryTimeoutMs: number;
  liveNotes: boolean;
  liveNotesModel: string;
  liveNotesTimeoutMs: number;
  notesTranslationTimeoutMs: number;
}

export const DEFAULTS = {
  sonioxModel: 'stt-rt-v6',
  sonioxWsUrl: 'wss://stt-rt.soniox.com/transcribe-websocket',
  sonioxAsyncModel: 'stt-async-v6',
  sonioxApiUrl: 'https://api.soniox.com',
  maxEndpointDelayMs: 1000,
  translationModel: 'claude-haiku-5-5',
  summaryModel: 'claude-opus-5-5',
  summaryEffort: 'medium' as SummaryEffort,
  translationTimeoutMs: 4000,
  summaryTimeoutMs: 240_000,
  liveNotes: true,
  liveNotesModel: 'claude-haiku-5-5',
  liveNotesTimeoutMs: 30_000,
  notesTranslationTimeoutMs: 30_000,
} as const;

const TRUE_VALUES = new Set(['true', '1', 'yes', 'on']);
const ERROR_CODE_SET: ReadonlySet<string> = new Set<string>(ERROR_CODES);

function str(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function parseBool(value: string | undefined): boolean {
  const v = str(value);
  return v !== undefined && TRUE_VALUES.has(v.toLowerCase());
}

function parseIntOr(value: string | undefined, fallback: number, min: number, max: number): number {
  const v = str(value);
  if (v === undefined) return fallback;
  const n = Number(v);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < min || n > max) return fallback;
  return n;
}

/** Boolean with a default: unset/empty -> fallback; known true/false words parse; anything else -> fallback. */
function parseBoolOr(value: string | undefined, fallback: boolean): boolean {
  const v = str(value)?.toLowerCase();
  if (v === undefined) return fallback;
  if (TRUE_VALUES.has(v)) return true;
  if (v === 'false' || v === '0' || v === 'no' || v === 'off') return false;
  return fallback;
}

function parseEffort(value: string | undefined): SummaryEffort {
  const v = str(value)?.toLowerCase();
  return v === 'low' || v === 'medium' || v === 'high' ? v : DEFAULTS.summaryEffort;
}

const NUMERIC_FAULTS = [
  'sttDropAfterMs',
  'translateFailEvery',
  'translateRefuseEvery',
  'translateDelayMs',
  'notesDelayMs',
  'liveNotesFailEvery',
] as const;
const CODE_FAULTS = ['sttOpenError', 'notesError', 'liveNotesError', 'notesTranslateError'] as const;

/**
 * Parse the MOCK_FAULTS JSON string. Throws a plain Error (no secrets involved) when the value is
 * malformed, so a typo in a test setup fails loudly instead of silently disabling a fault.
 */
export function parseMockFaults(raw: string | undefined): MockFaults {
  const text = str(raw);
  if (text === undefined) return {};
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('MOCK_FAULTS is not valid JSON');
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new Error('MOCK_FAULTS must be a JSON object');
  }
  const input = data as Record<string, unknown>;
  if ('summaryError' in input) {
    throw new Error('MOCK_FAULTS.summaryError was removed in protocol v2; use notesError');
  }
  const faults: MockFaults = {};
  const flip = input.sttSpeakerFlipEvery;
  if (flip !== undefined) {
    if (typeof flip !== 'number' || !Number.isInteger(flip) || flip < 1) {
      throw new Error('MOCK_FAULTS.sttSpeakerFlipEvery must be a positive integer');
    }
    faults.sttSpeakerFlipEvery = flip;
  }
  for (const key of NUMERIC_FAULTS) {
    const v = input[key];
    if (v === undefined) continue;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
      throw new Error(`MOCK_FAULTS.${key} must be a non-negative number`);
    }
    faults[key] = v;
  }
  for (const key of CODE_FAULTS) {
    const v = input[key];
    if (v === undefined) continue;
    if (typeof v !== 'string' || !ERROR_CODE_SET.has(v)) {
      throw new Error(`MOCK_FAULTS.${key} must be a known error code`);
    }
    faults[key] = v as ErrorCode;
  }
  return faults;
}

/** A number in [min, max] (optionally an integer), or undefined when unset or invalid (then the key is not sent). */
function parseNumberIn(value: string | undefined, min: number, max: number, integer: boolean): number | undefined {
  const v = str(value);
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) return undefined;
  return n;
}

/** STT_TURN_GAP_MS: unset/invalid -> default; "0" / "off" / "false" -> 0 (rule disabled); else an integer 100..5000. */
function parseTurnGap(value: string | undefined): number {
  const v = str(value)?.toLowerCase();
  if (v === 'off' || v === 'false' || v === '0') return 0;
  return parseIntOr(v, DEFAULT_TURN_GAP_MS, 100, 5000);
}

/** Parse all speech-related environment variables, applying defaults. */
export function parseSpeechEnv(env: EnvMap): SpeechEnv {
  return {
    mockMode: parseBool(env.MOCK_MODE),
    mockFaults: parseMockFaults(env.MOCK_FAULTS),
    sonioxApiKey: str(env.SONIOX_API_KEY),
    sonioxModel: str(env.SONIOX_STT_MODEL) ?? DEFAULTS.sonioxModel,
    sonioxWsUrl: str(env.SONIOX_WS_URL) ?? DEFAULTS.sonioxWsUrl,
    sonioxAsyncModel: str(env.SONIOX_ASYNC_MODEL) ?? DEFAULTS.sonioxAsyncModel,
    sonioxApiUrl: str(env.SONIOX_API_URL) ?? DEFAULTS.sonioxApiUrl,
    maxEndpointDelayMs: parseIntOr(env.STT_MAX_ENDPOINT_DELAY_MS, DEFAULTS.maxEndpointDelayMs, 500, 3000),
    endpointSensitivity: parseNumberIn(env.STT_ENDPOINT_SENSITIVITY, -1, 1, false),
    endpointLatencyLevel: parseNumberIn(env.STT_ENDPOINT_LATENCY_LEVEL, 0, 3, true),
    turnGapMs: parseTurnGap(env.STT_TURN_GAP_MS),
    anthropicApiKey: str(env.ANTHROPIC_API_KEY),
    translationModel: str(env.ANTHROPIC_TRANSLATION_MODEL) ?? DEFAULTS.translationModel,
    summaryModel: str(env.ANTHROPIC_SUMMARY_MODEL) ?? DEFAULTS.summaryModel,
    summaryEffort: parseEffort(env.SUMMARY_EFFORT),
    translationTimeoutMs: parseIntOr(env.TRANSLATION_TIMEOUT_MS, DEFAULTS.translationTimeoutMs, 100, 120_000),
    summaryTimeoutMs: parseIntOr(env.SUMMARY_TIMEOUT_MS, DEFAULTS.summaryTimeoutMs, 1000, 1_800_000),
    liveNotes: parseBoolOr(env.LIVE_NOTES, DEFAULTS.liveNotes),
    liveNotesModel: str(env.ANTHROPIC_LIVE_NOTES_MODEL) ?? DEFAULTS.liveNotesModel,
    liveNotesTimeoutMs: parseIntOr(env.LIVE_NOTES_TIMEOUT_MS, DEFAULTS.liveNotesTimeoutMs, 1000, 300_000),
    notesTranslationTimeoutMs: parseIntOr(
      env.NOTES_TRANSLATION_TIMEOUT_MS,
      DEFAULTS.notesTranslationTimeoutMs,
      1000,
      300_000,
    ),
  };
}
