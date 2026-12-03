import type { Logger } from '../log';
import { EgressError, type EgressClient } from './egress';

/** Waits before retry 1, 2 and 3 (ARCHITECTURE §19.5). */
export const RETRY_DELAYS_MS: readonly number[] = [1000, 5000, 30_000];
export const MAX_RETRY_AFTER_MS = 30_000;

export interface DeliveryOutcome {
  ok: boolean;
  /** Status of the last attempt that got an answer. */
  httpStatus: number | null;
  attempts: number;
  /** For failures: whether trying again later may succeed (5xx, 429, timeout, network). */
  retryable: boolean;
  /** Failure kind for the job message; never the URL. */
  reason: 'status' | 'blocked' | 'timeout' | 'network' | null;
}

export interface DeliverDeps {
  egress: EgressClient;
  sleep: (ms: number) => Promise<void>;
  log: Logger;
  /** Per attempt. Default 5000. */
  timeoutMs?: number;
}

function retryAfterMs(raw: string | string[] | undefined): number | null {
  const v = Array.isArray(raw) ? raw[0] : raw;
  if (!v || !/^\d+$/.test(v.trim())) return null;
  return Number(v.trim()) * 1000;
}

/**
 * One delivery with the policy of §19.5: 5 s per attempt, up to 3 retries after 1 s, 5 s, 30 s; 429 honours `Retry-After`
 * up to 30 s; other 4xx and 3xx (redirects are never followed) fail at once. Logs the status code or error name per attempt.
 */
export async function deliver(
  deps: DeliverDeps,
  destinationId: string,
  url: string,
  request: { headers: Record<string, string>; body: string },
): Promise<DeliveryOutcome> {
  let httpStatus: number | null = null;
  let attempt = 0;
  for (;;) {
    attempt++;
    let wait = RETRY_DELAYS_MS[attempt - 1] ?? 0;
    let retryable = false;
    let reason: DeliveryOutcome['reason'] = 'network';
    try {
      const res = await deps.egress.post(url, { ...request, timeoutMs: deps.timeoutMs ?? 5000 });
      httpStatus = res.status;
      deps.log.info('share delivery attempt', { destinationId, attempt, statusCode: res.status });
      if (res.status >= 200 && res.status < 300) return { ok: true, httpStatus, attempts: attempt, retryable: false, reason: null };
      reason = 'status';
      if (res.status === 429) {
        retryable = true;
        const asked = retryAfterMs(res.headers['retry-after']);
        if (asked !== null) wait = Math.min(asked, MAX_RETRY_AFTER_MS);
      } else retryable = res.status >= 500;
    } catch (err) {
      const kind = err instanceof EgressError ? err.kind : 'network';
      deps.log.info('share delivery attempt', { destinationId, attempt, errorName: err instanceof EgressError ? `egress.${kind}` : 'error' });
      if (kind === 'blocked' || kind === 'invalid') return { ok: false, httpStatus, attempts: attempt, retryable: false, reason: 'blocked' };
      reason = kind === 'timeout' ? 'timeout' : 'network';
      retryable = true;
    }
    if (!retryable) return { ok: false, httpStatus, attempts: attempt, retryable: false, reason };
    if (attempt > RETRY_DELAYS_MS.length) return { ok: false, httpStatus, attempts: attempt, retryable: true, reason };
    await deps.sleep(wait);
  }
}
