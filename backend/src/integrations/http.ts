import { authFailed, ExportError } from './errors';
import { ConnectionChangedError, IntegrationAuthError, ProviderNotConfiguredError } from './service';
import { ProviderHttpError } from './providers/types';

export const sleepMs = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Spaces request starts at least `minGapMs` apart. Share one instance per integration. Clock and sleep are injectable. */
export class Throttle {
  private nextAt = 0;

  constructor(
    private readonly minGapMs: number,
    private readonly now: () => number = Date.now,
    private readonly sleep: (ms: number) => Promise<void> = sleepMs,
  ) {}

  async wait(): Promise<void> {
    const start = Math.max(this.now(), this.nextAt);
    this.nextAt = start + this.minGapMs;
    const delay = start - this.now();
    if (delay > 0) await this.sleep(delay);
  }
}

/** How a client obtains and renews an access token. */
export interface TokenAccess {
  get(forceRefresh: boolean): Promise<string>;
  /** The provider rejected even a fresh token. */
  fail(): void;
}

export interface RetryDeps {
  sleep: (ms: number) => Promise<void>;
  throttle?: Throttle;
  /** Per-attempt timeout. Default 30 s. */
  timeoutMs?: number;
  /** Attempts per request including the first. Default 3. */
  maxAttempts?: number;
  /** Provider-specific: a 403 that really is a rate limit (treated like 429). Reads the response body itself. */
  isRateLimited403?: (res: Response) => Promise<boolean>;
}

/** Longest `Retry-After` wait a job accepts; a larger request fails the job (retryable) instead of sleeping. */
export const MAX_RETRY_AFTER_MS = 30_000;

const BACKOFF_BASE_MS = 1000;
const DEFAULT_RETRY_AFTER_MS = 1000;

/** Wait asked for by `Retry-After` (delta-seconds or HTTP-date); 1 s when absent or unparseable. */
function retryAfterMs(res: Response): number {
  const raw = res.headers.get('retry-after')?.trim();
  if (!raw) return DEFAULT_RETRY_AFTER_MS;
  if (/^\d+(\.\d+)?$/.test(raw)) return Math.ceil(Number(raw) * 1000);
  const date = Date.parse(raw);
  if (Number.isNaN(date)) return DEFAULT_RETRY_AFTER_MS;
  return Math.max(0, date - Date.now());
}

/** Reads at most `maxBytes` of a response body as text (the rest is dropped). */
export async function readBodyCapped(res: Response, maxBytes = 64 * 1024): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (size < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.length;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return Buffer.concat(chunks).subarray(0, maxBytes).toString('utf8');
}

async function accessToken(tokens: TokenAccess, force: boolean): Promise<string> {
  try {
    return await tokens.get(force);
  } catch (err) {
    if (err instanceof IntegrationAuthError) throw authFailed();
    if (err instanceof ConnectionChangedError) throw new ExportError('EXPORT_FAILED', err.message, true);
    if (err instanceof ProviderNotConfiguredError) throw new ExportError('EXPORT_FAILED', 'This integration is not configured on this server.', false);
    if (err instanceof ProviderHttpError) throw new ExportError('EXPORT_FAILED', 'The provider could not renew the access token.', true, err.status || undefined);
    throw err;
  }
}

/**
 * One provider call with the shared policy of ARCHITECTURE §18.6/§18.7: throttle, 429 → wait Retry-After, 5xx/network →
 * backoff 1 s, 2 s, at most `maxAttempts` attempts, 401 → renew the token once and retry (a second 401 →
 * INTEGRATION_AUTH_FAILED), other 4xx → EXPORT_FAILED (not retryable). Returns a 2xx Response; throws ExportError.
 */
export async function callWithRetry(deps: RetryDeps, tokens: TokenAccess, send: (token: string, signal: AbortSignal) => Promise<Response>): Promise<Response> {
  const maxAttempts = deps.maxAttempts ?? 3;
  let token = await accessToken(tokens, false);
  let refreshed = false;
  let lastStatus = 0;
  for (let attempt = 1; attempt <= maxAttempts; ) {
    await deps.throttle?.wait();
    let res: Response | null = null;
    try {
      res = await send(token, AbortSignal.timeout(deps.timeoutMs ?? 30_000));
    } catch {
      res = null; // network error or timeout
    }
    if (res?.ok) return res;
    const status = res?.status ?? 0;
    let rateLimited403 = false;
    if (res && status === 403 && deps.isRateLimited403) rateLimited403 = await deps.isRateLimited403(res).catch(() => false);
    lastStatus = status;
    if (res) await res.body?.cancel().catch(() => undefined);

    if (status === 401) {
      if (refreshed) {
        tokens.fail();
        throw authFailed();
      }
      refreshed = true;
      token = await accessToken(tokens, true);
      continue; // the renewal retry does not use up an attempt
    }
    const transient = status === 0 || status === 429 || status >= 500 || rateLimited403;
    if (!transient) throw new ExportError('EXPORT_FAILED', `The provider rejected the request (HTTP ${status}).`, false, status);
    if (attempt === maxAttempts) break;
    let wait = BACKOFF_BASE_MS * 2 ** (attempt - 1);
    if (status === 429 && res) {
      wait = retryAfterMs(res);
      if (wait > MAX_RETRY_AFTER_MS) throw new ExportError('EXPORT_FAILED', 'The provider asked to wait too long. Try again later.', true, 429);
    }
    await deps.sleep(wait);
    attempt++;
  }
  throw new ExportError('EXPORT_FAILED', lastStatus === 0 ? 'The provider could not be reached.' : `The provider kept failing (HTTP ${lastStatus}).`, true, lastStatus || undefined);
}
