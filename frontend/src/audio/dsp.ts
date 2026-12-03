/**
 * Pure audio DSP helpers (no Web Audio / DOM), so they can be unit-tested in Node and reused
 * inside the AudioWorklet. Target format: 16 kHz, mono, signed 16-bit little-endian PCM,
 * framed in 1600-sample (100 ms) chunks (see shared AUDIO_FORMAT / AUDIO_FRAME_BYTES).
 */

/** Name the worklet processor is registered under. */
export const PCM_WORKLET_NAME = 'pcm-encoder';

export const TARGET_SAMPLE_RATE = 16_000;
/** 100 ms at 16 kHz. */
export const FRAME_SAMPLES = 1600;

/** Average all channels into one. Missing/empty input yields `length` zeros. */
export function downmixToMono(channels: readonly Float32Array[], length?: number): Float32Array {
  const first = channels[0];
  if (!first) return new Float32Array(length ?? 0);
  if (channels.length === 1) return first;
  const out = new Float32Array(first.length);
  for (const channel of channels) {
    const n = Math.min(channel.length, out.length);
    for (let i = 0; i < n; i++) out[i] = (out[i] ?? 0) + (channel[i] ?? 0);
  }
  const inv = 1 / channels.length;
  for (let i = 0; i < out.length; i++) out[i] = (out[i] ?? 0) * inv;
  return out;
}

/** Float [-1, 1] -> Int16 with hard clipping and rounding. NaN becomes 0. */
export function floatToInt16(input: Float32Array): Int16Array {
  const out = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    let s = input[i] ?? 0;
    if (Number.isNaN(s)) s = 0;
    if (s > 1) s = 1;
    else if (s < -1) s = -1;
    out[i] = Math.round(s < 0 ? s * 32768 : s * 32767);
  }
  return out;
}

/** Int16 samples as little-endian bytes (wire format), independent of platform endianness. */
export function int16ToLittleEndianBuffer(samples: Int16Array): ArrayBuffer {
  const littleEndianHost = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
  if (littleEndianHost) {
    return samples.buffer.slice(samples.byteOffset, samples.byteOffset + samples.byteLength) as ArrayBuffer;
  }
  const buffer = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < samples.length; i++) view.setInt16(i * 2, samples[i] ?? 0, true);
  return buffer;
}

/** Peak level (0..1) of a PCM16 frame; handy for an "audio is flowing" indicator. */
export function peakLevel(samples: Int16Array): number {
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = Math.abs(samples[i] ?? 0);
    if (v > peak) peak = v;
  }
  return Math.min(1, peak / 32768);
}

/* ------------------------------------------------------------------ */
/* Low-pass + resampling                                               */
/* ------------------------------------------------------------------ */

/** Direct-form-I biquad low-pass section (RBJ cookbook), keeps state across blocks. */
class BiquadLowpass {
  private readonly b0: number;
  private readonly b1: number;
  private readonly b2: number;
  private readonly a1: number;
  private readonly a2: number;
  private x1 = 0;
  private x2 = 0;
  private y1 = 0;
  private y2 = 0;

  constructor(sampleRate: number, cutoffHz: number, q: number) {
    const w0 = (2 * Math.PI * cutoffHz) / sampleRate;
    const cos = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * q);
    const a0 = 1 + alpha;
    this.b0 = (1 - cos) / 2 / a0;
    this.b1 = (1 - cos) / a0;
    this.b2 = (1 - cos) / 2 / a0;
    this.a1 = (-2 * cos) / a0;
    this.a2 = (1 - alpha) / a0;
  }

  /** In-place filtering. */
  process(buf: Float32Array): void {
    let { x1, x2, y1, y2 } = this;
    for (let i = 0; i < buf.length; i++) {
      const x0 = buf[i] ?? 0;
      const y0 = this.b0 * x0 + this.b1 * x1 + this.b2 * x2 - this.a1 * y1 - this.a2 * y2;
      x2 = x1;
      x1 = x0;
      y2 = y1;
      y1 = y0;
      buf[i] = y0;
    }
    this.x1 = x1;
    this.x2 = x2;
    this.y1 = y1;
    this.y2 = y2;
  }
}

/**
 * Streaming resampler: 4th-order Butterworth low-pass (two biquads, cutoff 0.45 * outputRate)
 * followed by linear interpolation. State is carried across `process` calls, so any block size
 * works and the output has no discontinuities at block borders. Handles integer (48k -> 16k)
 * and fractional (44.1k -> 16k) ratios. Equal rates pass through untouched.
 */
export class Resampler {
  private readonly ratio: number;
  private readonly passthrough: boolean;
  private readonly filters: BiquadLowpass[];
  /** Position of the next output sample, in input samples relative to the current block start (may be -1..0). */
  private position = 0;
  private last = 0;

  constructor(
    readonly inputRate: number,
    readonly outputRate: number = TARGET_SAMPLE_RATE,
  ) {
    if (!(inputRate > 0) || !(outputRate > 0)) throw new RangeError('sample rates must be positive');
    this.ratio = inputRate / outputRate;
    this.passthrough = inputRate === outputRate;
    const cutoff = 0.45 * Math.min(inputRate, outputRate);
    this.filters = this.passthrough || inputRate < outputRate
      ? []
      : [new BiquadLowpass(inputRate, cutoff, 0.5412), new BiquadLowpass(inputRate, cutoff, 1.3065)];
  }

  process(input: Float32Array): Float32Array {
    if (this.passthrough) return input;
    const n = input.length;
    if (n === 0) return new Float32Array(0);
    const x = new Float32Array(input); // do not mutate the caller's buffer
    for (const f of this.filters) f.process(x);

    const out: number[] = [];
    let p = this.position;
    while (p < n - 1) {
      const i0 = Math.floor(p);
      const frac = p - i0;
      const s0 = i0 < 0 ? this.last : (x[i0] ?? 0);
      const s1 = x[i0 + 1] ?? 0;
      out.push(s0 + (s1 - s0) * frac);
      p += this.ratio;
    }
    this.position = p - n;
    this.last = x[n - 1] ?? 0;
    return Float32Array.from(out);
  }
}

/* ------------------------------------------------------------------ */
/* Framing                                                             */
/* ------------------------------------------------------------------ */

/** Collects samples and hands out exact `frameSamples`-sized frames. */
export class Framer {
  private pending: Int16Array = new Int16Array(0);

  constructor(readonly frameSamples: number = FRAME_SAMPLES) {
    if (!Number.isInteger(frameSamples) || frameSamples <= 0) throw new RangeError('invalid frame size');
  }

  push(samples: Int16Array): Int16Array[] {
    let data: Int16Array;
    if (this.pending.length === 0) {
      data = samples;
    } else {
      data = new Int16Array(this.pending.length + samples.length);
      data.set(this.pending, 0);
      data.set(samples, this.pending.length);
    }
    const frames: Int16Array[] = [];
    let offset = 0;
    while (data.length - offset >= this.frameSamples) {
      frames.push(data.slice(offset, offset + this.frameSamples));
      offset += this.frameSamples;
    }
    this.pending = data.slice(offset);
    return frames;
  }

  /** Samples waiting for a full frame. */
  get pendingSamples(): number {
    return this.pending.length;
  }

  /** Drops the incomplete tail (used when capture stops). */
  reset(): void {
    this.pending = new Int16Array(0);
  }
}

/* ------------------------------------------------------------------ */
/* Whole pipeline                                                      */
/* ------------------------------------------------------------------ */

/**
 * Input blocks of any size and channel count at `inputRate` -> 100 ms PCM16 frames at 16 kHz.
 * Used by the AudioWorklet; testable without Web Audio.
 */
export class PcmEncoder {
  private readonly resampler: Resampler;
  private readonly framer: Framer;

  constructor(inputRate: number, frameSamples: number = FRAME_SAMPLES) {
    this.resampler = new Resampler(inputRate, TARGET_SAMPLE_RATE);
    this.framer = new Framer(frameSamples);
  }

  /**
   * @param channels channel data of one render quantum (empty array = nothing connected)
   * @param blockLength length to use when `channels` is empty (emits silence so the timeline never stalls)
   */
  push(channels: readonly Float32Array[], blockLength = 128): Int16Array[] {
    const mono = downmixToMono(channels, blockLength);
    const resampled = this.resampler.process(mono);
    if (resampled.length === 0) return [];
    return this.framer.push(floatToInt16(resampled));
  }
}

/* ------------------------------------------------------------------ */
/* Per-source levels (audio.levels hint, ARCHITECTURE §17.7)           */
/* ------------------------------------------------------------------ */

/**
 * Integer dBFS range of an audio.levels value; the floor also means "no signal / not captured".
 * Mirrors AUDIO_LEVEL_MIN/MAX_DBFS from @p01/shared on purpose: this module is bundled into the
 * AudioWorklet, which must stay dependency-free. dsp.test.ts asserts the values stay equal.
 */
export const LEVEL_MIN_DBFS = -100;
export const LEVEL_MAX_DBFS = 0;

/** RMS of float samples [-1, 1] as an integer dBFS in [LEVEL_MIN_DBFS, LEVEL_MAX_DBFS]. */
export function rmsToDbfs(sumSquares: number, sampleCount: number): number {
  if (sampleCount <= 0 || !(sumSquares > 0)) return LEVEL_MIN_DBFS;
  const db = 10 * Math.log10(sumSquares / sampleCount);
  if (!Number.isFinite(db)) return LEVEL_MIN_DBFS;
  return Math.min(LEVEL_MAX_DBFS, Math.max(LEVEL_MIN_DBFS, Math.round(db)));
}

export interface MixedInputs {
  /** Mono sum of both sources (what gets encoded and sent). Same length as the input block. */
  mixed: Float32Array;
  mic: Float32Array | null;
  tab: Float32Array | null;
}

/**
 * Worklet inputs: input 0 = microphone, input 1 = tab audio (each may have no channels when the
 * source is absent). Each source is reduced to mono, then both are summed, which is what the
 * browser did when both fed one input, so the encoded audio does not change.
 */
export function mixSourceInputs(inputs: readonly (readonly Float32Array[])[], blockLength = 128): MixedInputs {
  const mic = inputs[0]?.length ? downmixToMono(inputs[0]) : null;
  const tab = inputs[1]?.length ? downmixToMono(inputs[1]) : null;
  if (mic && !tab) return { mixed: mic, mic, tab };
  if (tab && !mic) return { mixed: tab, mic, tab };
  if (!mic || !tab) return { mixed: new Float32Array(blockLength), mic, tab };
  const mixed = new Float32Array(Math.max(mic.length, tab.length));
  for (let i = 0; i < mixed.length; i++) mixed[i] = (mic[i] ?? 0) + (tab[i] ?? 0);
  return { mixed, mic, tab };
}

/**
 * Accumulates the energy of the mic and tab inputs (before mixing) between two frames and reports
 * integer dBFS for both. `take()` resets the window.
 */
export class LevelMeter {
  private micSquares = 0;
  private tabSquares = 0;
  private micCount = 0;
  private tabCount = 0;

  push(mic: Float32Array | null, tab: Float32Array | null): void {
    if (mic) {
      for (let i = 0; i < mic.length; i++) this.micSquares += (mic[i] ?? 0) ** 2;
      this.micCount += mic.length;
    }
    if (tab) {
      for (let i = 0; i < tab.length; i++) this.tabSquares += (tab[i] ?? 0) ** 2;
      this.tabCount += tab.length;
    }
  }

  take(): { mic: number; tab: number } {
    const levels = {
      mic: rmsToDbfs(this.micSquares, this.micCount),
      tab: rmsToDbfs(this.tabSquares, this.tabCount),
    };
    this.micSquares = this.tabSquares = 0;
    this.micCount = this.tabCount = 0;
    return levels;
  }
}
