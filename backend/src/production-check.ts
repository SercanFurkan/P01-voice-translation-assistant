import { DEV_EXTENSION_ORIGIN, LOOPBACK_HOSTS, rawAllowedOrigins, type AppConfig, type Env } from './config';

export interface ProductionCheckResult {
  problems: string[];
  warnings: string[];
}

const EXTENSION_ORIGIN_RE = /^chrome-extension:\/\/[a-p]{32}$/;

function blank(v: string | undefined): boolean {
  return v === undefined || v.trim() === '';
}

function isTrue(v: string | undefined): boolean {
  const s = (v ?? '').trim().toLowerCase();
  return s === 'true' || s === '1';
}

function isFalse(v: string | undefined): boolean {
  const s = (v ?? '').trim().toLowerCase();
  return s === 'false' || s === '0';
}

/** Normalised origin of `https://host[:port]` (default port dropped, host lower-cased); null for anything else. */
function httpsOriginOf(value: string): string | null {
  if (!/^https:\/\/[^/?#@\s]+$/i.test(value)) return null;
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && u.host !== '' ? u.origin : null;
  } catch {
    return null;
  }
}

/** Pure production configuration check (ARCHITECTURE §21.2). Messages name variables, never values. */
export function checkProduction(env: Env, config: AppConfig): ProductionCheckResult {
  const problems: string[] = [];
  const warnings: string[] = [];

  if (config.mockMode) problems.push('MOCK_MODE must be false in production');
  if (!isTrue(env.AUTH_REQUIRED)) problems.push('AUTH_REQUIRED must be true in production');
  for (const name of ['SONIOX_API_KEY', 'ANTHROPIC_API_KEY']) {
    if (blank(env[name])) problems.push(`${name} must be set in production`);
  }

  // P4: PUBLIC_BASE_URL
  let publicOrigin: string | null = null;
  if (blank(env.PUBLIC_BASE_URL)) {
    problems.push('PUBLIC_BASE_URL must be set in production');
  } else {
    try {
      const u = new URL(env.PUBLIC_BASE_URL!.trim());
      const ok = u.protocol === 'https:' && u.host !== '' && u.pathname === '/' && u.search === '' && u.hash === '' && u.username === '' && u.password === '';
      if (ok) publicOrigin = u.origin;
      else problems.push('PUBLIC_BASE_URL must be an https origin without path, query, fragment or credentials');
    } catch {
      problems.push('PUBLIC_BASE_URL must be an https origin without path, query, fragment or credentials');
    }
  }

  // P5-P7: ALLOWED_ORIGINS
  if (blank(env.ALLOWED_ORIGINS)) {
    problems.push('ALLOWED_ORIGINS must be set explicitly in production');
  } else {
    // Checked as written: config.allowedOrigins is already normalised (a path would be gone).
    const entries = rawAllowedOrigins(env);
    if (entries.some((o) => httpsOriginOf(o) === null && !EXTENSION_ORIGIN_RE.test(o))) {
      problems.push('ALLOWED_ORIGINS contains an entry that is not https://host[:port] or chrome-extension://<id>');
    }
    if (publicOrigin !== null && !entries.some((o) => httpsOriginOf(o) === publicOrigin)) {
      problems.push('ALLOWED_ORIGINS must include the origin of PUBLIC_BASE_URL');
    }
    if (entries.includes(DEV_EXTENSION_ORIGIN)) warnings.push('ALLOWED_ORIGINS contains the development extension origin');
  }

  if (blank(env.TRUST_PROXY)) problems.push('TRUST_PROXY must be set in production (per-IP limits would see only the proxy)');
  // P14: a /0 entry trusts every address, so X-Forwarded-For could be forged by anyone.
  if (config.trustProxy.some((e) => /\/0+$/.test(e))) problems.push('TRUST_PROXY must not contain an entry with prefix length 0 (it would trust every address)');
  if (blank(env.DAILY_COST_LIMIT_USD)) problems.push('DAILY_COST_LIMIT_USD must be set in production');
  if (config.logLevel === 'debug') problems.push('LOG_LEVEL must not be debug in production (debug logs transcript text)');
  if (config.databasePath === ':memory:') problems.push('DATABASE_PATH must not be :memory: in production');
  if (isFalse(env.REQUIRE_CONSENT)) problems.push('REQUIRE_CONSENT must not be false in production');
  if (!blank(env.OAUTH_REDIRECT_BASE_URL) && !/^https:\/\//i.test(env.OAUTH_REDIRECT_BASE_URL!.trim())) {
    problems.push('OAUTH_REDIRECT_BASE_URL must be https in production');
  }

  if (config.storageBackend === 'files') warnings.push('STORAGE_BACKEND=files: account deletion/export are unavailable in files mode');
  if (config.sessionRetentionDays === null) warnings.push('SESSION_RETENTION_DAYS: no retention configured; the privacy notice must state indefinite storage');
  if (!config.pdfChromiumSandbox) warnings.push('PDF_CHROMIUM_SANDBOX=false: Chromium sandbox is off');
  if (!LOOPBACK_HOSTS.has(config.host)) warnings.push('HOST is not a loopback address: the backend should listen on 127.0.0.1 behind the reverse proxy');
  if (config.metricsToken === null) warnings.push('METRICS_TOKEN is empty: metrics only reachable from loopback');
  if (!blank(env.SMTP_URL)) {
    try {
      const u = new URL(env.SMTP_URL!.trim());
      if (u.protocol === 'smtp:' && u.port === '25') warnings.push('SMTP_URL uses smtp:// on port 25: use port 587 (STARTTLS) or smtps://');
    } catch {
      /* invalid SMTP_URL is reported by the email config */
    }
  }

  return { problems, warnings };
}
