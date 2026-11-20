/** Helpers shared by the manual smoke scripts. Pure functions are unit-tested (test/scripts-lib.test.ts). */

/** Nearest-rank percentile (p in 0..100) of a list of numbers; NaN for an empty list. */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))] as number;
}

export function summarizeLatencies(values: readonly number[]): { n: number; p50: number; p95: number; max: number } {
  return {
    n: values.length,
    p50: percentile(values, 50),
    p95: percentile(values, 95),
    max: values.length ? Math.max(...values) : Number.NaN,
  };
}

export interface WavInfo {
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  /** Raw PCM payload of the "data" chunk. */
  pcm: Uint8Array;
}

/** Minimal RIFF/WAVE (PCM) parser. Throws a readable Error for anything else. */
export function parseWav(bytes: Uint8Array): WavInfo {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (offset: number): string => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  if (bytes.length < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('Not a RIFF/WAVE file');
  let offset = 12;
  let fmt: { format: number; channels: number; sampleRate: number; bits: number } | null = null;
  while (offset + 8 <= bytes.length) {
    const id = tag(offset);
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (id === 'fmt ') {
      fmt = {
        format: view.getUint16(body, true),
        channels: view.getUint16(body + 2, true),
        sampleRate: view.getUint32(body + 4, true),
        bits: view.getUint16(body + 14, true),
      };
    } else if (id === 'data') {
      if (!fmt) throw new Error('WAV "data" chunk before "fmt " chunk');
      if (fmt.format !== 1) throw new Error(`Unsupported WAV format ${fmt.format} (need PCM = 1)`);
      const end = Math.min(bytes.length, body + size);
      return {
        sampleRate: fmt.sampleRate,
        channels: fmt.channels,
        bitsPerSample: fmt.bits,
        pcm: bytes.subarray(body, end),
      };
    }
    offset = body + size + (size % 2);
  }
  throw new Error('WAV has no "data" chunk');
}

/** Throws unless the WAV is 16 kHz / mono / 16-bit (what the pipeline sends to the STT). */
export function assertPipelineFormat(info: WavInfo): void {
  if (info.sampleRate !== 16000 || info.channels !== 1 || info.bitsPerSample !== 16) {
    throw new Error(
      `WAV must be 16 kHz, mono, 16-bit PCM (got ${info.sampleRate} Hz, ${info.channels} ch, ${info.bitsPerSample} bit). ` +
        'Convert with: ffmpeg -i input.wav -ar 16000 -ac 1 -c:a pcm_s16le output.wav',
    );
  }
}

/** Load `.env` from the current directory if present (Node 20.12+); never prints values. */
export function loadDotEnv(): void {
  try {
    process.loadEnvFile('.env');
  } catch {
    // no .env: rely on the process environment
  }
}

export function fmtMs(ms: number): string {
  return Number.isFinite(ms) ? `${Math.round(ms)} ms` : 'n/a';
}
