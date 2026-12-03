import { describe, expect, it } from 'vitest';
import { AUDIO_LEVEL_MAX_DBFS, AUDIO_LEVEL_MIN_DBFS } from '@p01/shared';
import {
  FRAME_SAMPLES,
  Framer,
  PcmEncoder,
  Resampler,
  downmixToMono,
  floatToInt16,
  int16ToLittleEndianBuffer,
  LEVEL_MAX_DBFS,
  LEVEL_MIN_DBFS,
  LevelMeter,
  mixSourceInputs,
  rmsToDbfs,
  peakLevel,
} from '../src/audio/dsp';

function sine(freq: number, rate: number, seconds: number, amp = 0.5): Float32Array {
  const n = Math.round(rate * seconds);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = amp * Math.sin((2 * Math.PI * freq * i) / rate);
  return out;
}

/** Peak amplitude ignoring the filter's start-up transient. */
function steadyPeak(x: Float32Array, skip = 400): number {
  let peak = 0;
  for (let i = skip; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i] ?? 0));
  return peak;
}

function inBlocks(x: Float32Array, size: number): Float32Array[] {
  const blocks: Float32Array[] = [];
  for (let i = 0; i < x.length; i += size) blocks.push(x.slice(i, i + size));
  return blocks;
}

function concat(parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

describe('downmixToMono', () => {
  it('averages channels', () => {
    const out = downmixToMono([new Float32Array([1, 0, -1]), new Float32Array([0, 1, -1])]);
    expect(Array.from(out)).toEqual([0.5, 0.5, -1]);
  });
  it('returns the single channel as is and zeros for no channels', () => {
    const c = new Float32Array([0.1, 0.2]);
    expect(downmixToMono([c])).toBe(c);
    expect(Array.from(downmixToMono([], 4))).toEqual([0, 0, 0, 0]);
  });
});

describe('floatToInt16', () => {
  it('scales full range and clips beyond [-1, 1]', () => {
    const out = floatToInt16(new Float32Array([0, 1, -1, 2, -3, 0.5, -0.5]));
    expect(Array.from(out)).toEqual([0, 32767, -32768, 32767, -32768, 16384, -16384]);
  });
  it('maps NaN to 0 and does not overflow on infinities', () => {
    expect(Array.from(floatToInt16(new Float32Array([NaN, Infinity, -Infinity])))).toEqual([
      0, 32767, -32768,
    ]);
  });
});

describe('int16ToLittleEndianBuffer', () => {
  it('writes little-endian bytes and copies the data', () => {
    const src = new Int16Array([1, -2, 0x1234]);
    const buf = int16ToLittleEndianBuffer(src);
    expect(buf.byteLength).toBe(6);
    expect(Array.from(new Uint8Array(buf))).toEqual([0x01, 0x00, 0xfe, 0xff, 0x34, 0x12]);
    src[0] = 99;
    expect(new Int16Array(buf)[0]).toBe(1);
  });
  it('respects subarray offsets', () => {
    const view = new Int16Array([5, 6, 7, 8]).subarray(1, 3);
    expect(new Int16Array(int16ToLittleEndianBuffer(view))).toEqual(new Int16Array([6, 7]));
  });
});

describe('peakLevel', () => {
  it('returns 0 for silence and ~1 for full scale', () => {
    expect(peakLevel(new Int16Array(10))).toBe(0);
    expect(peakLevel(new Int16Array([0, -32768]))).toBe(1);
    expect(peakLevel(new Int16Array([16384]))).toBeCloseTo(0.5, 3);
  });
});

describe('Resampler', () => {
  it('48 kHz -> 16 kHz gives a third of the samples', () => {
    const out = new Resampler(48_000).process(sine(440, 48_000, 1));
    expect(Math.abs(out.length - 16_000)).toBeLessThanOrEqual(1);
  });

  it('44.1 kHz -> 16 kHz gives the right sample count for fractional ratios', () => {
    const r = new Resampler(44_100);
    const out = concat(inBlocks(sine(440, 44_100, 2), 128).map((b) => r.process(b)));
    expect(Math.abs(out.length - 32_000)).toBeLessThanOrEqual(2);
  });

  it('keeps speech-band tones (1 kHz) at full amplitude', () => {
    const out = new Resampler(48_000).process(sine(1000, 48_000, 0.5, 0.5));
    expect(steadyPeak(out)).toBeGreaterThan(0.47);
    expect(steadyPeak(out)).toBeLessThan(0.53);
  });

  it('keeps the frequency: 1 kHz tone has ~1000 zero crossings per second pair', () => {
    const out = new Resampler(48_000).process(sine(1000, 48_000, 1));
    let crossings = 0;
    for (let i = 1; i < out.length; i++) if ((out[i - 1] ?? 0) < 0 && (out[i] ?? 0) >= 0) crossings++;
    expect(Math.abs(crossings - 1000)).toBeLessThanOrEqual(2);
  });

  it('attenuates content above the new Nyquist (12 kHz would alias to 4 kHz)', () => {
    const out = new Resampler(48_000).process(sine(12_000, 48_000, 0.5, 0.5));
    expect(steadyPeak(out)).toBeLessThan(0.1);
  });

  it('is independent of the block size', () => {
    const input = sine(700, 44_100, 0.5);
    const whole = new Resampler(44_100).process(input);
    const r = new Resampler(44_100);
    const chunked = concat(inBlocks(input, 128).map((b) => r.process(b)));
    expect(chunked.length).toBe(whole.length);
    for (let i = 0; i < whole.length; i++) expect(chunked[i]).toBeCloseTo(whole[i] ?? 0, 5);
  });

  it('handles tiny blocks (1 sample) and empty blocks', () => {
    const r = new Resampler(48_000);
    expect(r.process(new Float32Array(0)).length).toBe(0);
    let total = 0;
    const input = sine(300, 48_000, 0.1);
    for (const v of input) total += r.process(new Float32Array([v])).length;
    expect(Math.abs(total - 1600)).toBeLessThanOrEqual(1);
  });

  it('does not modify the input buffer', () => {
    const input = sine(300, 48_000, 0.01);
    const copy = new Float32Array(input);
    new Resampler(48_000).process(input);
    expect(input).toEqual(copy);
  });

  it('passes 16 kHz through and rejects invalid rates', () => {
    const input = sine(300, 16_000, 0.1);
    expect(new Resampler(16_000).process(input)).toBe(input);
    expect(() => new Resampler(0)).toThrow(RangeError);
  });

  it('upsamples 8 kHz without a low-pass (smoke)', () => {
    const out = new Resampler(8_000).process(sine(300, 8_000, 0.5));
    expect(Math.abs(out.length - 8_000)).toBeLessThanOrEqual(2);
  });
});

describe('Framer', () => {
  it('emits exact 1600-sample frames and carries the remainder', () => {
    const f = new Framer();
    expect(f.frameSamples).toBe(1600);
    expect(f.push(new Int16Array(1000))).toHaveLength(0);
    expect(f.pendingSamples).toBe(1000);
    const frames = f.push(new Int16Array(2300));
    expect(frames).toHaveLength(2);
    expect(frames.every((x) => x.length === 1600)).toBe(true);
    expect(f.pendingSamples).toBe(100);
  });

  it('preserves sample order across pushes', () => {
    const f = new Framer(4);
    const out = [...f.push(Int16Array.from([1, 2, 3])), ...f.push(Int16Array.from([4, 5, 6, 7, 8, 9]))];
    expect(out.map((x) => Array.from(x))).toEqual([
      [1, 2, 3, 4],
      [5, 6, 7, 8],
    ]);
    expect(f.pendingSamples).toBe(1);
    f.reset();
    expect(f.pendingSamples).toBe(0);
  });

  it('rejects invalid sizes', () => {
    expect(() => new Framer(0)).toThrow(RangeError);
  });
});

describe('PcmEncoder', () => {
  it('turns 48 kHz render quanta into 100 ms (3200-byte) frames', () => {
    const enc = new PcmEncoder(48_000);
    const frames: Int16Array[] = [];
    for (const block of inBlocks(sine(440, 48_000, 1.05), 128)) frames.push(...enc.push([block]));
    expect(frames.length).toBeGreaterThanOrEqual(10);
    for (const f of frames) {
      expect(f.length).toBe(FRAME_SAMPLES);
      expect(int16ToLittleEndianBuffer(f).byteLength).toBe(3200);
    }
    expect(peakLevel(frames[5] ?? new Int16Array(0))).toBeGreaterThan(0.4);
  });

  it('mixes stereo to mono', () => {
    const enc = new PcmEncoder(16_000);
    const ch = sine(500, 16_000, 0.1, 0.8);
    const frames = enc.push([ch, ch]);
    expect(frames).toHaveLength(1);
    expect(peakLevel(frames[0] ?? new Int16Array(0))).toBeCloseTo(0.8, 1);
  });

  it('emits silence when nothing is connected, so the timeline keeps running', () => {
    const enc = new PcmEncoder(48_000);
    let frames = 0;
    for (let i = 0; i < 375; i++) frames += enc.push([], 128).length; // 1 s of 128-sample quanta
    expect(frames).toBeGreaterThanOrEqual(9);
    expect(frames).toBeLessThanOrEqual(10);
  });

  it('clips hot (summed) signals instead of wrapping', () => {
    const enc = new PcmEncoder(16_000);
    const loud = new Float32Array(1600).fill(1.8);
    const [frame] = enc.push([loud]);
    expect(frame?.every((v) => v === 32767)).toBe(true);
  });
});

describe('per-source levels (audio.levels)', () => {
  const block = (value: number, n = 128) => new Float32Array(n).fill(value);

  it('rmsToDbfs gives integer dBFS clamped to [-100, 0]', () => {
    expect(rmsToDbfs(0, 128)).toBe(LEVEL_MIN_DBFS); // silence
    expect(rmsToDbfs(5, 0)).toBe(LEVEL_MIN_DBFS); // nothing measured (source absent)
    expect(rmsToDbfs(128, 128)).toBe(0); // full scale
    expect(rmsToDbfs(128 * 4, 128)).toBe(0); // above full scale is clamped
    expect(rmsToDbfs(128 * 0.25, 128)).toBe(-6); // amplitude 0.5
    expect(rmsToDbfs(128 * 1e-14, 128)).toBe(LEVEL_MIN_DBFS); // below the floor
    expect(rmsToDbfs(Number.NaN, 128)).toBe(LEVEL_MIN_DBFS);
    for (const power of [1e-9, 3.3e-5, 0.0123, 0.5, 1]) {
      const db = rmsToDbfs(power * 128, 128);
      expect(Number.isInteger(db)).toBe(true);
      expect(db).toBeGreaterThanOrEqual(-100);
      expect(db).toBeLessThanOrEqual(0);
    }
  });

  it('measures mic and tab separately, before they are mixed', () => {
    const meter = new LevelMeter();
    const loud = block(0.5);
    const quiet = block(0.005);
    for (let i = 0; i < 10; i++) meter.push(loud, quiet);
    expect(meter.take()).toEqual({ mic: -6, tab: -46 });
    // the window is reset by take()
    expect(meter.take()).toEqual({ mic: LEVEL_MIN_DBFS, tab: LEVEL_MIN_DBFS });
  });

  it('reports the floor for a source that is not connected', () => {
    const meter = new LevelMeter();
    meter.push(block(0.5), null);
    expect(meter.take()).toEqual({ mic: -6, tab: LEVEL_MIN_DBFS });
    meter.push(null, block(0.5));
    expect(meter.take()).toEqual({ mic: LEVEL_MIN_DBFS, tab: -6 });
  });

  it('mixSourceInputs sums both sources and keeps a single source untouched', () => {
    const both = mixSourceInputs([[block(0.25)], [block(0.5)]]);
    expect(both.mixed[0]).toBeCloseTo(0.75);
    expect(both.mic).not.toBeNull();
    expect(both.tab).not.toBeNull();

    const mic = block(0.25);
    expect(mixSourceInputs([[mic], []]).mixed).toBe(mic);
    expect(mixSourceInputs([[], [mic]]).mixed).toBe(mic);

    const none = mixSourceInputs([[], []], 128);
    expect(none.mixed).toHaveLength(128);
    expect(none.mic).toBeNull();
    expect(none.tab).toBeNull();
  });

  it('the worklet mix path gives the same bytes as the old single-input path for one source', () => {
    const left = sine(440, 48_000, 1.2, 0.6);
    const right = sine(660, 48_000, 1.2, 0.3);
    for (const channels of [[left], [left, right]]) {
      const oldPath = new PcmEncoder(48_000);
      const newPath = new PcmEncoder(48_000);
      const oldFrames: Int16Array[] = [];
      const newFrames: Int16Array[] = [];
      for (let at = 0; at + 128 <= left.length; at += 128) {
        const block = channels.map((channel) => channel.subarray(at, at + 128));
        oldFrames.push(...oldPath.push(block, 128));
        // what the worklet does now: mixSourceInputs([mic, tab]) then push([mixed])
        newFrames.push(...newPath.push([mixSourceInputs([block, []], 128).mixed], 128));
      }
      expect(newFrames.length).toBeGreaterThan(5);
      expect(newFrames.length).toBe(oldFrames.length);
      newFrames.forEach((frame, i) => {
        expect(Array.from(new Uint8Array(int16ToLittleEndianBuffer(frame)))).toEqual(
          Array.from(new Uint8Array(int16ToLittleEndianBuffer(oldFrames[i] as Int16Array))),
        );
      });
    }
  });

  it('the level range mirrors the shared protocol constants', () => {
    expect(LEVEL_MIN_DBFS).toBe(AUDIO_LEVEL_MIN_DBFS);
    expect(LEVEL_MAX_DBFS).toBe(AUDIO_LEVEL_MAX_DBFS);
  });

  it('a stereo source is reduced to mono before it is measured', () => {
    const meter = new LevelMeter();
    const { mic, tab } = mixSourceInputs([[block(0.5), block(0.5)], []]);
    meter.push(mic, tab);
    expect(meter.take().mic).toBe(-6);
  });
});
