import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { verifyZoomWebhook, zoomSignature, zoomUrlValidationResponse } from '../src/integrations/zoom-webhook';

// Fixture body as raw bytes (never re-serialized). Expected values were computed independently with Python's hmac.
const RAW = readFileSync(new URL('./fixtures/zoom/rtms-started.json', import.meta.url));
const SECRET = 'test-secret-token-0000';
const TS = '1764700000';
const SIG = 'v0=aa8e71b1e69460b20da9e7f94ca2b9555b68418147032e55f2fe901e0b096de9';
const NOW = 1764700000 * 1000 + 10_000;

describe('Zoom webhook signature (spike B)', () => {
  it('matches the independently computed fixture signature', () => {
    expect(zoomSignature(SECRET, TS, RAW)).toBe(SIG);
  });

  it('accepts the fixture and rejects a tampered body, wrong secret or wrong signature', () => {
    expect(verifyZoomWebhook(SECRET, { signature: SIG, timestamp: TS }, RAW, NOW)).toEqual({ ok: true });
    const tampered = RAW.toString('utf8').replace('rtms_started', 'rtms_stopped');
    expect(verifyZoomWebhook(SECRET, { signature: SIG, timestamp: TS }, tampered, NOW)).toEqual({ ok: false, reason: 'bad_signature' });
    expect(verifyZoomWebhook('other-secret', { signature: SIG, timestamp: TS }, RAW, NOW)).toEqual({ ok: false, reason: 'bad_signature' });
    expect(verifyZoomWebhook(SECRET, { signature: 'v0=00', timestamp: TS }, RAW, NOW)).toEqual({ ok: false, reason: 'bad_signature' });
  });

  it('rejects re-serialized JSON (the raw body must be used)', () => {
    const reserialized = JSON.stringify(JSON.parse(RAW.toString('utf8')), null, 2);
    expect(verifyZoomWebhook(SECRET, { signature: SIG, timestamp: TS }, reserialized, NOW).ok).toBe(false);
  });

  it('rejects missing headers and timestamps outside ±5 minutes', () => {
    expect(verifyZoomWebhook(SECRET, { signature: undefined, timestamp: TS }, RAW, NOW)).toEqual({ ok: false, reason: 'missing_headers' });
    expect(verifyZoomWebhook(SECRET, { signature: SIG, timestamp: 'abc' }, RAW, NOW)).toEqual({ ok: false, reason: 'missing_headers' });
    expect(verifyZoomWebhook(SECRET, { signature: SIG, timestamp: TS }, RAW, NOW + 6 * 60_000)).toEqual({ ok: false, reason: 'stale_timestamp' });
  });

  it('answers endpoint.url_validation with the HMAC of the plain token', () => {
    expect(zoomUrlValidationResponse(SECRET, 'qgg8vlvZRS6UYooatFL8Aw')).toEqual({
      plainToken: 'qgg8vlvZRS6UYooatFL8Aw',
      encryptedToken: 'c3f85c0d36d4449186efff3da05913ad719c30f4380bf5a592d9e9ca12640713',
    });
  });
});
