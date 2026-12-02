import { describe, expect, it } from 'vitest';
import { FRAME_SAMPLES, PcmEncoder, floatToInt16 } from '../src/audio/dsp';
import { meetingPlatform } from '../src/meeting-tabs';

describe('meetingPlatform', () => {
  it.each([
    ['https://meet.google.com/abc-defg-hij', 'meet'],
    ['https://meet.google.com/abc-defg-hij?authuser=1', 'meet'],
    ['https://meet.google.com/', null],
    ['https://teams.microsoft.com/v2/', 'teams'],
    ['https://teams.live.com/meet/123', 'teams'],
    ['https://app.zoom.us/wc/123456/join', 'zoom'],
    ['https://zoom.us/j/123', null],
    ['http://meet.google.com/abc-defg-hij', null],
    ['not a url', null],
  ] as const)('%s → %s', (url, expected) => {
    expect(meetingPlatform(url)).toBe(expected);
  });
});

describe('DSP copy (same behaviour as the web app)', () => {
  it('48 kHz blocks become exact 100 ms frames at 16 kHz', () => {
    const enc = new PcmEncoder(48_000);
    const frames: Int16Array[] = [];
    for (let i = 0; i < 400; i++) frames.push(...enc.push([new Float32Array(128).fill(0.25)], 128));
    expect(frames.length).toBeGreaterThanOrEqual(10);
    expect(frames.every((f) => f.length === FRAME_SAMPLES)).toBe(true);
  });

  it('clips and rounds', () => {
    expect(Array.from(floatToInt16(new Float32Array([2, -2, 0, Number.NaN])))).toEqual([32767, -32768, 0, 0]);
  });
});
