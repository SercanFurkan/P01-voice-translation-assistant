/** Bytes per millisecond of the wire format (16 kHz * 2 bytes). */
export const BYTES_PER_MS = 32;

interface Chunk {
  /** Absolute byte position of the chunk start on the session audio timeline. */
  start: number;
  data: Uint8Array;
}

/**
 * Keeps the most recent `maxMs` of audio, addressed by absolute position on the session timeline
 * (ms = bytes / 32). Used to replay audio into a new STT stream after a drop.
 */
export class AudioRingBuffer {
  private chunks: Chunk[] = [];
  private bufferedBytes = 0;
  private totalBytes = 0;
  private readonly maxBytes: number;

  constructor(maxMs = 10_000) {
    this.maxBytes = Math.floor(maxMs * BYTES_PER_MS);
  }

  /** Total audio ever pushed, in ms. */
  get endMs(): number {
    return this.totalBytes / BYTES_PER_MS;
  }

  /** Position (ms) of the oldest byte still buffered; equals endMs when empty. */
  get startMs(): number {
    return (this.totalBytes - this.bufferedBytes) / BYTES_PER_MS;
  }

  push(pcm: Uint8Array): void {
    if (pcm.length === 0) return;
    // Copy: the caller's buffer may be reused by the WS layer.
    this.chunks.push({ start: this.totalBytes, data: pcm.slice() });
    this.totalBytes += pcm.length;
    this.bufferedBytes += pcm.length;
    this.trim();
  }

  /**
   * Audio from `fromMs` (clamped to the buffered range) up to the newest byte, as contiguous chunks.
   * The start is aligned down to a whole 16-bit sample.
   */
  sliceFrom(fromMs: number): Uint8Array[] {
    const oldest = this.totalBytes - this.bufferedBytes;
    let from = Math.max(oldest, Math.floor(Math.max(0, fromMs) * BYTES_PER_MS));
    from -= from % 2;
    if (from >= this.totalBytes) return [];
    const out: Uint8Array[] = [];
    for (const chunk of this.chunks) {
      const end = chunk.start + chunk.data.length;
      if (end <= from) continue;
      out.push(from > chunk.start ? chunk.data.subarray(from - chunk.start) : chunk.data);
    }
    return out;
  }

  clear(): void {
    this.chunks = [];
    this.bufferedBytes = 0;
  }

  private trim(): void {
    while (this.bufferedBytes > this.maxBytes && this.chunks.length > 1) {
      const dropped = this.chunks.shift()!;
      this.bufferedBytes -= dropped.data.length;
    }
    // A single oversized chunk: keep only its tail.
    if (this.bufferedBytes > this.maxBytes && this.chunks.length === 1) {
      const only = this.chunks[0]!;
      let cut = this.bufferedBytes - this.maxBytes;
      cut += cut % 2;
      this.chunks[0] = { start: only.start + cut, data: only.data.subarray(cut) };
      this.bufferedBytes -= cut;
    }
  }
}
