import { describe, expect, it } from 'vitest';
import { assertPipelineFormat, parseWav, percentile, summarizeLatencies } from '../scripts/lib';

function wav(sampleRate: number, channels: number, bits: number, pcm: Uint8Array, format = 1, extraChunk = false): Uint8Array {
  const extra = extraChunk ? 8 + 3 + 1 : 0; // odd-sized chunk + pad byte
  const out = new Uint8Array(44 + extra + pcm.length);
  const v = new DataView(out.buffer);
  const w = (o: number, s: string) => [...s].forEach((c, i) => (out[o + i] = c.charCodeAt(0)));
  w(0, 'RIFF'); v.setUint32(4, out.length - 8, true); w(8, 'WAVE');
  w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, format, true); v.setUint16(22, channels, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, (sampleRate * channels * bits) / 8, true);
  v.setUint16(32, (channels * bits) / 8, true); v.setUint16(34, bits, true);
  let o = 36;
  if (extraChunk) {
    w(o, 'LIST'); v.setUint32(o + 4, 3, true); o += 12;
  }
  w(o, 'data'); v.setUint32(o + 4, pcm.length, true);
  out.set(pcm, o + 8);
  return out;
}

describe('percentile / summarizeLatencies', () => {
  it('nearest-rank percentiles', () => {
    const v = [100, 200, 300, 400, 500, 600, 700, 800, 900, 1000];
    expect(percentile(v, 50)).toBe(500);
    expect(percentile(v, 95)).toBe(1000);
    expect(percentile([5], 95)).toBe(5);
    expect(percentile([3, 1, 2], 0)).toBe(1);
    expect(percentile([], 50)).toBeNaN();
  });
  it('summary', () => {
    expect(summarizeLatencies([10, 20, 30])).toEqual({ n: 3, p50: 20, p95: 30, max: 30 });
    expect(summarizeLatencies([]).n).toBe(0);
  });
});

describe('parseWav', () => {
  it('reads format and the data payload', () => {
    const pcm = new Uint8Array([1, 2, 3, 4]);
    const info = parseWav(wav(16000, 1, 16, pcm));
    expect(info).toMatchObject({ sampleRate: 16000, channels: 1, bitsPerSample: 16 });
    expect([...info.pcm]).toEqual([1, 2, 3, 4]);
  });
  it('skips unknown (odd-sized, padded) chunks before data', () => {
    const info = parseWav(wav(16000, 1, 16, new Uint8Array([9, 9]), 1, true));
    expect([...info.pcm]).toEqual([9, 9]);
  });
  it('rejects garbage and non-PCM', () => {
    expect(() => parseWav(new Uint8Array(10))).toThrow(/RIFF/);
    expect(() => parseWav(wav(16000, 1, 16, new Uint8Array(2), 3))).toThrow(/Unsupported WAV format/);
  });
  it('assertPipelineFormat explains how to convert', () => {
    expect(() => assertPipelineFormat(parseWav(wav(44100, 2, 16, new Uint8Array(4))))).toThrow(/ffmpeg/);
    expect(() => assertPipelineFormat(parseWav(wav(16000, 1, 16, new Uint8Array(4))))).not.toThrow();
  });
});
