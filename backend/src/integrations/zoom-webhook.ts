import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Zoom webhook signature check (spike B, issue #1; docs/spikes/zoom.md). Not wired to a route yet: the RTMS
 * prototype only runs after the user approves Developer Pack spend.
 *
 * Zoom signs `v0:{x-zm-request-timestamp}:{raw body}` with HMAC-SHA256 keyed by the app's Secret Token and sends
 * `x-zm-signature: v0=<hex>`. The raw body must be used as received; re-serialized JSON changes the bytes.
 */

/** Requests older or newer than this are rejected (replay protection). */
export const ZOOM_MAX_CLOCK_SKEW_MS = 5 * 60_000;

export type ZoomVerifyResult = { ok: true } | { ok: false; reason: 'missing_headers' | 'stale_timestamp' | 'bad_signature' };

export function zoomSignature(secretToken: string, timestamp: string, rawBody: string | Buffer): string {
  const body = typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8');
  return 'v0=' + createHmac('sha256', secretToken).update(`v0:${timestamp}:${body}`).digest('hex');
}

export function verifyZoomWebhook(
  secretToken: string,
  headers: { signature: string | undefined; timestamp: string | undefined },
  rawBody: string | Buffer,
  nowMs: number = Date.now(),
): ZoomVerifyResult {
  const { signature, timestamp } = headers;
  if (!signature || !timestamp || !/^\d{1,13}$/.test(timestamp)) return { ok: false, reason: 'missing_headers' };
  if (Math.abs(nowMs - Number(timestamp) * 1000) > ZOOM_MAX_CLOCK_SKEW_MS) return { ok: false, reason: 'stale_timestamp' };
  const expected = Buffer.from(zoomSignature(secretToken, timestamp, rawBody));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given) ? { ok: true } : { ok: false, reason: 'bad_signature' };
}

/**
 * Answer to Zoom's `endpoint.url_validation` event (sent when the URL is saved and every 72 h):
 * `{ plainToken, encryptedToken: hex(HMAC-SHA256(secretToken, plainToken)) }`.
 */
export function zoomUrlValidationResponse(secretToken: string, plainToken: string): { plainToken: string; encryptedToken: string } {
  return { plainToken, encryptedToken: createHmac('sha256', secretToken).update(plainToken).digest('hex') };
}
