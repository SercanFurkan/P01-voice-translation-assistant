import { describe, expect, it } from 'vitest';
import { BackgroundController } from '../src/background/controller';
import type { CaptureOptions } from '../src/messages';
import { SessionTimeline } from '../src/offscreen/timeline';
import { CallLog, fakeBackground } from './fakes';

describe('SessionTimeline (fake clock)', () => {
  it('maps wall-clock times onto the audio timeline within ±500 ms, despite worklet jitter', () => {
    const tl = new SessionTimeline();
    expect(tl.toTimelineMs(0)).toBeNull();
    const start = 1_700_000_000_000;
    // 60 s of frames delivered with ±40 ms jitter, like an AudioWorklet under load.
    for (let i = 1; i <= 600; i++) tl.onFrame(start + i * 100 + ((i * 37) % 81) - 40);
    for (const wall of [start + 60_000, start + 60_400]) {
      expect(Math.abs(tl.toTimelineMs(wall)! - (wall - start))).toBeLessThanOrEqual(500);
    }
    const mid = new SessionTimeline();
    for (let i = 1; i <= 300; i++) mid.onFrame(start + i * 100 + ((i * 53) % 61) - 30);
    expect(Math.abs(mid.toTimelineMs(start + 30_200)! - 30_200)).toBeLessThanOrEqual(500);
  });

  it('never returns a negative position', () => {
    const tl = new SessionTimeline();
    tl.onFrame(10_000);
    expect(tl.toTimelineMs(0)).toBe(0);
  });
});

describe('consent step (fake chrome.*)', () => {
  it('does not start capture before the user confirmed', async () => {
    const log = new CallLog();
    const c = new BackgroundController(fakeBackground(log).deps);
    const noConsent: CaptureOptions = { mic: false, sourceLanguage: 'tr', targetLanguage: 'en' };
    expect(await c.start(7, noConsent)).toMatchObject({ ok: false, error: 'CONSENT_MISSING' });
    expect(log.calls).toEqual([]); // no stream id, no offscreen document, no session
  });
});
