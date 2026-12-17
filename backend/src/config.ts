import { existsSync } from 'node:fs';
import { isIP } from 'node:net';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkProduction } from './production-check';

/** Repo root (backend/src -> backend -> root). Relative DATA_DIR / frontend/dist are resolved against it. */
export const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export const LOG_LEVELS: readonly LogLevel[] = ['debug', 'info', 'warn', 'error'];

export type Env = Readonly<Record<string, string | undefined>>;

export interface AppConfig {
  port: number;
  host: string;
  allowedOrigins: readonly string[];
  /** Absolute path. */
  dataDir: string;
  /** Absolute path of the built frontend (served when it exists). */
  frontendDistDir: string;
  resumeGraceMs: number;
  maxSessionMinutes: number;
  translationConcurrency: number;
  translatePartials: boolean;
  sttMaxEndpointDelayMs: number;
  /** NODE_ENV=production (trimmed, lower-cased): enables the production check (ARCHITECTURE §21.2). */
  production: boolean;
  /** TRUST_PROXY: IPs, CIDRs or `loopback` whose X-Forwarded-For is believed (§21.4). Empty = trust nobody. */
  trustProxy: readonly string[];
  /** SESSION_LIMIT: running sessions per server (§21.6). */
  sessionLimit: number;
  /** USER_SESSION_LIMIT: running sessions per signed-in user. */
  userSessionLimit: number;
  /** USER_DAILY_MINUTES: meeting minutes per user per UTC day; null = off. */
  userDailyMinutes: number | null;
  /** WS_CONNECTIONS_PER_IP: open WebSocket connections per client IP (bucket, see ipLimitKey). */
  wsConnectionsPerIp: number;
  /** PAIRING_RATE_LIMIT_IP_MAX: POST /api/extension/pair per client IP per 15 minutes. */
  pairingRateLimitIpMax: number;
  /** DAILY_COST_LIMIT_USD: server-wide estimated cost per UTC day above which new sessions are refused; null = off. */
  dailyCostLimitUsd: number | null;
  /** METRICS_TOKEN: Bearer token of GET /api/metrics (>= 32 chars). Secret, never logged. */
  metricsToken: string | null;
  /** BACKUP_DIR: absolute path of the SQLite backup directory. Default `<dataDir>/backups`. */
  backupDir: string;
  /** BACKUP_KEEP: number of newest backups kept. */
  backupKeep: number;
  /** Final notes timeout (env name kept from v1: SUMMARY_TIMEOUT_MS). */
  notesTimeoutMs: number;
  /** Timeout of one notes translation attempt. */
  notesTranslationTimeoutMs: number;
  /** LIVE_NOTES: live notes drafts during the meeting. */
  liveNotes: boolean;
  liveNotesIntervalMs: number;
  liveNotesMinNewSegments: number;
  liveNotesTimeoutMs: number;
  /** PDF_RENDER_TIMEOUT_MS: max time of one PDF export, counted from the moment it enters the render queue. */
  pdfRenderTimeoutMs: number;
  /** PDF_CHROMIUM_PATH: explicit Chromium binary, or null to auto-detect. */
  pdfChromiumPath: string | null;
  /** PDF_CHROMIUM_SANDBOX: keep Chromium's sandbox on (default). Root-in-container setups may need false. */
  pdfChromiumSandbox: boolean;
  /** DIARIZATION: server default for speaker labels (v3 sessions may override it per session). */
  diarization: boolean;
  /** AUTO_SPEAKER_NAMES: name speakers from their own introductions (needs diarization; ARCHITECTURE §17.12). Default true. */
  autoSpeakerNames: boolean;
  /**
   * POST_DIARIZATION (ARCHITECTURE §17.13): keep the session audio in a temp file and correct the speakers from the
   * whole recording when the meeting ends. Default = DIARIZATION; false also disables the audio retention.
   */
  postDiarization: boolean;
  /** POST_DIARIZATION_TIMEOUT_MS: base wait for the speaker pass; the limit is this + half the audio length. Default 90 s. */
  postDiarizationTimeoutMs: number;
  /** POST_DIARIZATION_MAX_TIMEOUT_MS: hard cap of the whole pass (the notes never wait longer). Default 4 min. */
  postDiarizationMaxTimeoutMs: number;
  /** POST_DIARIZATION_MAX_MINUTES: longer recordings skip the pass (live speakers stay). Default 180. */
  postDiarizationMaxMinutes: number;
  logLevel: LogLevel;
  mockMode: boolean;
  /** DATABASE_PATH: SQLite file of the user store. Default `<DATA_DIR>/minuvo.db`; `:memory:` for tests. */
  databasePath: string;
  /** STORAGE_BACKEND: `db` (default) keeps meetings in SQLite; `files` is the one-release rollback (ARCHITECTURE §20.14). */
  storageBackend: 'files' | 'db';
  /** SESSION_RETENTION_DAYS: meetings are deleted this many days after they ended; null = off. */
  sessionRetentionDays: number | null;
  /** AUTH_REQUIRED: true rejects anonymous /api/sessions/* and /ws. False keeps the anonymous local mode. */
  authRequired: boolean;
  /** SESSION_COOKIE_TTL_MS: absolute lifetime of a login session (and the cookie's Max-Age). */
  sessionCookieTtlMs: number;
  /** SESSION_IDLE_TTL_MS: a login session unused this long is invalid. */
  sessionIdleTtlMs: number;
  /** EXTENSION_TOKEN_TTL_MS: lifetime of an extension bearer token. */
  extensionTokenTtlMs: number;
  /** LOGIN_RATE_LIMIT_MAX: login/signup attempts per email per window. */
  loginRateLimitMax: number;
  /** LOGIN_RATE_LIMIT_IP_MAX: login/signup attempts per client IP per window. */
  loginRateLimitIpMax: number;
  /** LOGIN_RATE_LIMIT_WINDOW_MS: fixed window of both limits. */
  loginRateLimitWindowMs: number;
  /** PUBLIC_BASE_URL: when it starts with https://, the session cookie gets `Secure`. */
  publicBaseUrl: string | null;
  /** REQUIRE_CONSENT: session.start needs a valid consent (§16). Default: false on a loopback HOST, true otherwise. */
  requireConsent: boolean;
  /** SPEAKER_NAME_MIN_SHARE: share (0..1) of a speaker's overlap one platform name needs (§16.3). */
  speakerNameMinShare: number;
  /** SPEAKER_NAME_MIN_OVERLAP_MS: minimum total overlap before a name is proposed. */
  speakerNameMinOverlapMs: number;
  /** SPEAKER_NAME_OFFSET_MS: the page's speaking indicator lags the audio by about this much. */
  speakerNameOffsetMs: number;
  /** OAuth integrations (ARCHITECTURE §18.2). */
  integrations: IntegrationsConfig;
  /** Sharing by email, Slack and webhooks (ARCHITECTURE §19.2). */
  sharing: SharingConfig;
}

export interface SharingConfig {
  /** False without SMTP_URL (+ EMAIL_FROM): POST …/email answers 503. */
  emailEnabled: boolean;
  /** Why email is disabled (names only, no values); null when enabled or when SMTP_URL is simply unset. */
  emailDisabledReason: string | null;
  /** Full SMTP URL including credentials. Never logged. */
  smtpUrl: string | null;
  emailFrom: string | null;
  emailRatePerHour: number;
  emailRatePerDay: number;
}

export interface IntegrationsConfig {
  /** False without a valid TOKEN_ENCRYPTION_KEY and a redirect base URL: every integration route answers 503. */
  enabled: boolean;
  /** Why the integrations are disabled (no values); null when enabled. */
  disabledReason: string | null;
  /** 32-byte AES key (decoded). Never logged. Null when disabled. */
  encryptionKey: Buffer | null;
  /** Origin without trailing slash the providers redirect back to; null when disabled. */
  redirectBaseUrl: string | null;
  notion: { clientId: string; clientSecret: string } | null;
  google: { clientId: string; clientSecret: string } | null;
}

/** 32 random bytes as base64 (44 chars) or hex (64 chars); null when it is neither. */
export function parseEncryptionKey(raw: string | undefined): Buffer | null {
  const v = raw?.trim() ?? '';
  if (/^[0-9a-fA-F]{64}$/.test(v)) return Buffer.from(v, 'hex');
  if (/^[A-Za-z0-9+/]{43}=$/.test(v)) {
    const key = Buffer.from(v, 'base64');
    return key.length === 32 ? key : null;
  }
  return null;
}

export const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/** Thrown for invalid environment values. Messages name the variable, never its value. */
export class ConfigError extends Error {
  readonly problems: readonly string[];
  constructor(problems: readonly string[]) {
    super(`Invalid configuration: ${problems.join('; ')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

/**
 * Load `<root>/.env` into process.env if the file exists (built into Node >= 20.12).
 * Existing environment variables win. Never reads or prints the file contents itself.
 * Returns true if a file was loaded.
 */
export function loadDotEnv(path: string = resolve(PROJECT_ROOT, '.env')): boolean {
  if (!existsSync(path)) return false;
  process.loadEnvFile(path);
  return true;
}

function blank(v: string | undefined): v is undefined {
  return v === undefined || v.trim() === '';
}

/** Dev build of the Chrome extension (id pinned by the manifest key, extension/public/manifest.json). */
export const DEV_EXTENSION_ORIGIN = 'chrome-extension://ipamjgmklnicjihomadkbgkhpfbbmipj';

/** Entries of ALLOWED_ORIGINS as written (trimmed, trailing slashes removed). */
export function rawAllowedOrigins(env: Env): string[] {
  return (env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter((o) => o !== '');
}

/**
 * Canonical form of an http(s) origin as a browser sends it in the Origin header: lower-case host, default port
 * dropped. Other entries (chrome-extension://...) and unparsable ones are kept as given.
 */
export function normalizeOrigin(origin: string): string {
  if (!/^https?:\/\//i.test(origin)) return origin;
  try {
    return new URL(origin).origin;
  } catch {
    return origin;
  }
}

export function defaultAllowedOrigins(port: number): string[] {
  const origins = [
    DEV_EXTENSION_ORIGIN,
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'http://localhost:8787',
    'http://127.0.0.1:8787',
  ];
  if (port !== 0) {
    const suffix = port === 80 ? '' : `:${port}`;
    origins.push(`http://localhost${suffix}`, `http://127.0.0.1${suffix}`, `http://[::1]${suffix}`);
  }
  return [...new Set(origins)];
}

const DISABLED_INTEGRATIONS: IntegrationsConfig = {
  enabled: false,
  disabledReason: null,
  encryptionKey: null,
  redirectBaseUrl: null,
  notion: null,
  google: null,
};

/** SMTP_URL must be smtp:// or smtps:// with a host; EMAIL_FROM is required with it. Reasons name variables only. */
function parseEmail(env: Env): Pick<SharingConfig, 'emailEnabled' | 'emailDisabledReason' | 'smtpUrl' | 'emailFrom'> {
  const off = (reason: string | null) => ({ emailEnabled: false, emailDisabledReason: reason, smtpUrl: null, emailFrom: null });
  if (blank(env.SMTP_URL)) return off(null);
  const smtpUrl = env.SMTP_URL!.trim();
  try {
    const u = new URL(smtpUrl);
    if ((u.protocol !== 'smtp:' && u.protocol !== 'smtps:') || u.hostname === '') return off('SMTP_URL is not a valid smtp(s) URL');
    // Credentials are decoded when the transport is built: a bad escape (`%ZZ`) must disable email here, not crash later.
    decodeURIComponent(u.username);
    decodeURIComponent(u.password);
  } catch {
    return off('SMTP_URL is not a valid smtp(s) URL');
  }
  if (blank(env.EMAIL_FROM)) return off('EMAIL_FROM missing');
  return { emailEnabled: true, emailDisabledReason: null, smtpUrl, emailFrom: env.EMAIL_FROM!.trim() };
}

function isHttpUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return (u.protocol === 'http:' || u.protocol === 'https:') && u.host !== '';
  } catch {
    return false;
  }
}

function parseIntegrations(env: Env, publicBaseUrl: string | null): IntegrationsConfig {
  const key = parseEncryptionKey(env.TOKEN_ENCRYPTION_KEY);
  const explicit = !blank(env.OAUTH_REDIRECT_BASE_URL);
  const base = explicit ? env.OAUTH_REDIRECT_BASE_URL!.trim().replace(/\/+$/, '') : publicBaseUrl;
  const pair = (id: string, secret: string): { clientId: string; clientSecret: string } | null =>
    blank(env[id]) || blank(env[secret]) ? null : { clientId: env[id]!.trim(), clientSecret: env[secret]!.trim() };
  const notion = pair('NOTION_CLIENT_ID', 'NOTION_CLIENT_SECRET');
  const google = pair('GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET');
  if (!key) return { ...DISABLED_INTEGRATIONS, disabledReason: 'TOKEN_ENCRYPTION_KEY missing or invalid', notion, google };
  if (!base) return { ...DISABLED_INTEGRATIONS, disabledReason: 'OAUTH_REDIRECT_BASE_URL missing', notion, google };
  if (!isHttpUrl(base)) {
    const name = explicit ? 'OAUTH_REDIRECT_BASE_URL' : 'PUBLIC_BASE_URL';
    return { ...DISABLED_INTEGRATIONS, disabledReason: `${name} is not a valid http(s) URL`, notion, google };
  }
  return { enabled: true, disabledReason: null, encryptionKey: key, redirectBaseUrl: base, notion, google };
}

const LOOPBACK_ENTRIES = ['127.0.0.0/8', '::1/128', '::ffff:127.0.0.0/104'];

/** True for an IPv4/IPv6 address or an address/prefix CIDR with a valid prefix length. */
function isIpOrCidr(entry: string): boolean {
  const slash = entry.indexOf('/');
  if (slash < 0) return isIP(entry) !== 0;
  const version = isIP(entry.slice(0, slash));
  const prefix = entry.slice(slash + 1);
  if (version === 0 || !/^\d{1,3}$/.test(prefix)) return false;
  return Number(prefix) <= (version === 4 ? 32 : 128);
}

/** Expand `loopback` and validate every entry; returns null when one entry is invalid. */
export function parseTrustProxy(raw: string | undefined): string[] | null {
  if (blank(raw)) return [];
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const entry = part.trim();
    if (entry === '') continue;
    if (entry.toLowerCase() === 'loopback') out.push(...LOOPBACK_ENTRIES);
    else if (isIpOrCidr(entry)) out.push(entry);
    else return null;
  }
  return [...new Set(out)];
}

/** Parse and validate env into an AppConfig. Works with an empty env (all defaults). */
export function parseConfig(env: Env, opts: { projectRoot?: string } = {}): AppConfig {
  const root = opts.projectRoot ?? PROJECT_ROOT;
  const problems: string[] = [];

  const int = (name: string, def: number, min: number, max: number): number => {
    const raw = env[name];
    if (blank(raw)) return def;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < min || n > max) {
      problems.push(`${name} must be an integer between ${min} and ${max}`);
      return def;
    }
    return n;
  };
  const fraction = (name: string, def: number): number => {
    const raw = env[name];
    if (blank(raw)) return def;
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0 || n > 1) {
      problems.push(`${name} must be a number greater than 0 and at most 1`);
      return def;
    }
    return n;
  };
  const bool = (name: string, def: boolean): boolean => {
    const raw = env[name];
    if (blank(raw)) return def;
    const v = raw.trim().toLowerCase();
    if (v === 'true' || v === '1') return true;
    if (v === 'false' || v === '0') return false;
    problems.push(`${name} must be true or false`);
    return def;
  };

  const port = int('PORT', 8787, 0, 65535);
  const host = blank(env.HOST) ? '127.0.0.1' : env.HOST!.trim();

  const allowedOrigins = blank(env.ALLOWED_ORIGINS)
    ? defaultAllowedOrigins(port)
    : [...new Set(rawAllowedOrigins(env).map(normalizeOrigin))];

  const rawLevel = blank(env.LOG_LEVEL) ? 'info' : env.LOG_LEVEL!.trim().toLowerCase();
  let logLevel: LogLevel = 'info';
  if ((LOG_LEVELS as readonly string[]).includes(rawLevel)) logLevel = rawLevel as LogLevel;
  else problems.push('LOG_LEVEL must be one of debug|info|warn|error');

  const diarization = bool('DIARIZATION', false);
  const dataDirRaw = blank(env.DATA_DIR) ? './data' : env.DATA_DIR!.trim();
  const dataDir = isAbsolute(dataDirRaw) ? dataDirRaw : resolve(root, dataDirRaw);

  let storageBackend: 'files' | 'db' = 'db';
  if (!blank(env.STORAGE_BACKEND)) {
    const v = env.STORAGE_BACKEND!.trim().toLowerCase();
    if (v === 'db' || v === 'files') storageBackend = v;
    else problems.push('STORAGE_BACKEND must be db or files');
  }
  let sessionRetentionDays: number | null = null;
  if (!blank(env.SESSION_RETENTION_DAYS)) {
    const raw = env.SESSION_RETENTION_DAYS!.trim();
    const n = /^\d+$/.test(raw) ? Number(raw) : NaN; // digits only: no "1e2", "0x10", "+5"
    if (!Number.isInteger(n) || n > 3650) problems.push('SESSION_RETENTION_DAYS must be an integer between 0 and 3650');
    else if (n > 0) sessionRetentionDays = n;
  }

  const production = (env.NODE_ENV ?? '').trim().toLowerCase() === 'production';

  const trustProxy = parseTrustProxy(env.TRUST_PROXY);
  if (trustProxy === null) problems.push('TRUST_PROXY contains an invalid address');

  const userDailyMinutesRaw = int('USER_DAILY_MINUTES', 480, 0, 10_080);
  const userDailyMinutes = userDailyMinutesRaw === 0 ? null : userDailyMinutesRaw;

  let dailyCostLimitUsd: number | null = null;
  if (!blank(env.DAILY_COST_LIMIT_USD)) {
    const raw = env.DAILY_COST_LIMIT_USD!.trim();
    const n = /^\d+(\.\d{1,2})?$/.test(raw) ? Number(raw) : NaN;
    if (!(n > 0 && n <= 100_000)) problems.push('DAILY_COST_LIMIT_USD must be a decimal number greater than 0 and at most 100000 (max 2 decimals)');
    else dailyCostLimitUsd = n;
  }

  let metricsToken: string | null = null;
  if (!blank(env.METRICS_TOKEN)) {
    const t = env.METRICS_TOKEN!.trim();
    if (t.length < 32) problems.push('METRICS_TOKEN must be at least 32 characters');
    else if (/\s/.test(t)) problems.push('METRICS_TOKEN must not contain whitespace');
    else metricsToken = t;
  }

  const backupDirRaw = blank(env.BACKUP_DIR) ? null : env.BACKUP_DIR!.trim();
  const backupDir = backupDirRaw === null ? resolve(dataDir, 'backups') : isAbsolute(backupDirRaw) ? backupDirRaw : resolve(root, backupDirRaw);

  const config: AppConfig = {
    production,
    trustProxy: trustProxy ?? [],
    sessionLimit: int('SESSION_LIMIT', 5, 1, 10_000),
    userSessionLimit: int('USER_SESSION_LIMIT', 2, 1, 100),
    userDailyMinutes,
    wsConnectionsPerIp: int('WS_CONNECTIONS_PER_IP', 20, 1, 10_000),
    pairingRateLimitIpMax: int('PAIRING_RATE_LIMIT_IP_MAX', 10, 1, 10_000),
    dailyCostLimitUsd,
    metricsToken,
    backupDir,
    backupKeep: int('BACKUP_KEEP', 14, 1, 365),
    port,
    host,
    allowedOrigins,
    dataDir,
    frontendDistDir: resolve(root, 'frontend', 'dist'),
    resumeGraceMs: int('SESSION_RESUME_GRACE_MS', 120_000, 0, 24 * 3_600_000),
    maxSessionMinutes: int('MAX_SESSION_MINUTES', 240, 1, 24 * 60),
    translationConcurrency: int('TRANSLATION_CONCURRENCY', 3, 1, 16),
    translatePartials: bool('TRANSLATE_PARTIALS', false),
    sttMaxEndpointDelayMs: int('STT_MAX_ENDPOINT_DELAY_MS', 1000, 500, 3000),
    notesTimeoutMs: int('SUMMARY_TIMEOUT_MS', 240_000, 1000, 3_600_000),
    notesTranslationTimeoutMs: int('NOTES_TRANSLATION_TIMEOUT_MS', 30_000, 1000, 300_000),
    liveNotes: bool('LIVE_NOTES', true),
    liveNotesIntervalMs: int('LIVE_NOTES_INTERVAL_MS', 180_000, 1000, 1_800_000),
    liveNotesMinNewSegments: int('LIVE_NOTES_MIN_NEW_SEGMENTS', 8, 1, 500),
    liveNotesTimeoutMs: int('LIVE_NOTES_TIMEOUT_MS', 30_000, 1000, 300_000),
    pdfRenderTimeoutMs: int('PDF_RENDER_TIMEOUT_MS', 20_000, 1000, 120_000),
    pdfChromiumPath: blank(env.PDF_CHROMIUM_PATH) ? null : env.PDF_CHROMIUM_PATH!.trim(),
    pdfChromiumSandbox: bool('PDF_CHROMIUM_SANDBOX', true),
    diarization,
    autoSpeakerNames: bool('AUTO_SPEAKER_NAMES', true),
    postDiarization: bool('POST_DIARIZATION', diarization),
    postDiarizationTimeoutMs: int('POST_DIARIZATION_TIMEOUT_MS', 90_000, 1000, 3_600_000),
    postDiarizationMaxTimeoutMs: int('POST_DIARIZATION_MAX_TIMEOUT_MS', 240_000, 1000, 3_600_000),
    postDiarizationMaxMinutes: int('POST_DIARIZATION_MAX_MINUTES', 180, 1, 300),
    logLevel,
    mockMode: bool('MOCK_MODE', false),
    databasePath: blank(env.DATABASE_PATH)
      ? resolve(dataDir, 'minuvo.db')
      : env.DATABASE_PATH!.trim() === ':memory:'
        ? ':memory:'
        : isAbsolute(env.DATABASE_PATH!.trim())
          ? env.DATABASE_PATH!.trim()
          : resolve(root, env.DATABASE_PATH!.trim()),
    storageBackend,
    sessionRetentionDays,
    authRequired: bool('AUTH_REQUIRED', false),
    sessionCookieTtlMs: int('SESSION_COOKIE_TTL_MS', 30 * 24 * 3_600_000, 60_000, 365 * 24 * 3_600_000),
    sessionIdleTtlMs: int('SESSION_IDLE_TTL_MS', 7 * 24 * 3_600_000, 60_000, 365 * 24 * 3_600_000),
    extensionTokenTtlMs: int('EXTENSION_TOKEN_TTL_MS', 12 * 3_600_000, 60_000, 30 * 24 * 3_600_000),
    loginRateLimitMax: int('LOGIN_RATE_LIMIT_MAX', 10, 1, 10_000),
    loginRateLimitIpMax: int('LOGIN_RATE_LIMIT_IP_MAX', 50, 1, 100_000),
    loginRateLimitWindowMs: int('LOGIN_RATE_LIMIT_WINDOW_MS', 15 * 60_000, 1000, 24 * 3_600_000),
    publicBaseUrl: blank(env.PUBLIC_BASE_URL) ? null : env.PUBLIC_BASE_URL!.trim().replace(/\/+$/, ''),
    requireConsent: bool('REQUIRE_CONSENT', production || !LOOPBACK_HOSTS.has(host)),
    speakerNameMinShare: fraction('SPEAKER_NAME_MIN_SHARE', 0.6),
    speakerNameMinOverlapMs: int('SPEAKER_NAME_MIN_OVERLAP_MS', 20_000, 0, 3_600_000),
    speakerNameOffsetMs: int('SPEAKER_NAME_OFFSET_MS', 500, -5000, 5000),
    integrations: DISABLED_INTEGRATIONS,
    sharing: {
      emailEnabled: false,
      emailDisabledReason: null,
      smtpUrl: null,
      emailFrom: null,
      emailRatePerHour: int('EMAIL_RATE_LIMIT_PER_HOUR', 10, 1, 10_000),
      emailRatePerDay: int('EMAIL_RATE_LIMIT_PER_DAY', 50, 1, 10_000),
    },
  };

  config.integrations = parseIntegrations(env, config.publicBaseUrl);
  Object.assign(config.sharing, parseEmail(env));
  // One error with the parse problems and the production problems together.
  const all = config.production ? [...problems, ...checkProduction(env, config).problems] : problems;
  if (all.length > 0) throw new ConfigError(all);
  return config;
}
