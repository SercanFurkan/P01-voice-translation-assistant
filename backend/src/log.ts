import type { Env, LogLevel } from './config';

const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export const REDACTED = '[REDACTED]';

/** Field names whose values are never logged. */
const SECRET_KEY_RE = /(api[_-]?key|secret|token|authorization|password|passwd|bearer|cookie|salt|pairing[_-]?code)/i;

/** Sharing data (ARCHITECTURE §19.7): recipients, destination URLs and signatures are never logged. `to` only as an exact key. */
const SHARE_KEY_RE = /^(recipients?|e-?mails?|to|webhook_?url|destination_?url|signatures?)$/i;

/** Client addresses are personal data (ARCHITECTURE §21.4): never logged, exact keys only. */
const IP_KEY_RE = /^(ips?|peer|client_?ip|remote_?ip|remote_?address|x-?forwarded-?for|x-?real-?ip|forwarded)$/i;

/** Meeting text (ARCHITECTURE §20.14, §22): search queries, snippets, user titles, glossary content and bookmark notes are never logged. */
const MEETING_TEXT_KEY_RE = /^(q|query|snippet|title|glossary|entries|terms?|csv|note|bookmarkNote)$/i;

/** Plain usage counters (numbers only) that merely contain the word "token". */
const TOKEN_COUNT_KEY_RE = /^((input|output)Tokens|translationTokens)$/;

/** Env variable names whose values are treated as secrets and scrubbed from every string. */
const SECRET_ENV_RE = /(API_KEY|SECRET|TOKEN|PASSWORD)/i;

/** Minimum length for a value to be scrubbed from free text (avoids wiping short common strings). */
const MIN_SECRET_LENGTH = 6;

export function collectSecrets(env: Env): string[] {
  const out: string[] = [];
  for (const [name, value] of Object.entries(env)) {
    if (value && value.length >= MIN_SECRET_LENGTH && SECRET_ENV_RE.test(name)) out.push(value);
  }
  // SMTP_URL does not match the secret-name pattern, but it carries credentials: scrub the URL and its password.
  const smtp = env.SMTP_URL?.trim();
  if (smtp) {
    out.push(smtp);
    try {
      const u = new URL(smtp);
      for (const part of [u.password, safeDecode(u.password), u.username, safeDecode(u.username)]) {
        if (part.length >= MIN_SECRET_LENGTH && !out.includes(part)) out.push(part);
      }
    } catch {
      /* not a URL: the whole value is already scrubbed */
    }
  }
  // Longest first so overlapping secrets are scrubbed completely.
  return out.sort((a, b) => b.length - a.length);
}

function safeDecode(v: string): string {
  try {
    return decodeURIComponent(v);
  } catch {
    return v;
  }
}

export type LogFields = Record<string, unknown>;

export interface Logger {
  debug(msg: string, fields?: LogFields): void;
  info(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
  error(msg: string, fields?: LogFields): void;
  child(bindings: LogFields): Logger;
}

export type LogSink = (line: string) => void;

export interface LoggerOptions {
  level?: LogLevel;
  /** Receives one JSON line per entry. Default: stdout. */
  sink?: LogSink;
  /** Secret values (e.g. API keys) to scrub from every logged string. */
  secrets?: readonly string[];
  now?: () => Date;
}

export function redactString(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const s of secrets) {
    if (out.includes(s)) out = out.split(s).join(REDACTED);
  }
  // Authorization-style headers pasted into messages.
  return out.replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]{8,}/g, `$1 ${REDACTED}`);
}

/** Deep-copy `value`, hiding secret-looking keys and known secret values. Cycle-safe. */
export function redactValue(value: unknown, secrets: readonly string[], seen = new WeakSet<object>(), depth = 0): unknown {
  if (typeof value === 'string') return redactString(value, secrets);
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return '[Circular]';
  if (depth > 6) return '[Truncated]';
  seen.add(value);
  if (value instanceof Error) {
    const code = (value as { code?: unknown }).code;
    return {
      name: value.name,
      message: redactString(value.message, secrets),
      ...(typeof code === 'string' ? { code } : {}),
    };
  }
  if (Array.isArray(value)) return value.map((v) => redactValue(v, secrets, seen, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = (SECRET_KEY_RE.test(k) || IP_KEY_RE.test(k) || SHARE_KEY_RE.test(k) || MEETING_TEXT_KEY_RE.test(k)) && !(TOKEN_COUNT_KEY_RE.test(k) && typeof v === 'number') ? REDACTED : redactValue(v, secrets, seen, depth + 1);
  }
  return out;
}

export function createLogger(options: LoggerOptions = {}, bindings: LogFields = {}): Logger {
  const level = options.level ?? 'info';
  const secrets = options.secrets ?? [];
  const sink: LogSink = options.sink ?? ((line) => process.stdout.write(line + '\n'));
  const now = options.now ?? (() => new Date());

  const emit = (lvl: LogLevel, msg: string, fields?: LogFields): void => {
    if (ORDER[lvl] < ORDER[level]) return;
    const entry = redactValue({ ...bindings, ...fields }, secrets) as Record<string, unknown>;
    const line = JSON.stringify({ time: now().toISOString(), level: lvl, msg: redactString(msg, secrets), ...entry });
    sink(line);
  };

  return {
    debug: (m, f) => emit('debug', m, f),
    info: (m, f) => emit('info', m, f),
    warn: (m, f) => emit('warn', m, f),
    error: (m, f) => emit('error', m, f),
    child: (extra) => createLogger(options, { ...bindings, ...extra }),
  };
}

/** A logger that discards everything (tests). */
export const silentLogger: Logger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  child() {
    return silentLogger;
  },
};
