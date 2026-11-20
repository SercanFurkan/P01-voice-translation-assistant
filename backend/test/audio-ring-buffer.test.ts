import { describe, expect, it } from 'vitest';
import { AudioRingBuffer } from '../src/session/audio-ring-buffer';

const ms = (n: number, fill = 0) => new Uint8Array(n * 32).fill(fill);
const total = (chunks: Uint8Array[]) => chunks.reduce((n, c) => n + c.length, 0);

describe('AudioRingBuffer', () => {
  it('tracks the timeline in ms', () => {
    const b = new AudioRingBuffer(1000);
    expect(b.endMs).toBe(0);
    b.push(ms(100));
    b.push(ms(250));
    expect(b.endMs).toBe(350);
    expect(b.startMs).toBe(0);
  });

  it('drops the oldest chunks beyond the limit but keeps absolute positions', () => {
    const b = new AudioRingBuffer(1000);
    for (let i = 0; i < 15; i++) b.push(ms(100)); // 1500 ms
    expect(b.endMs).toBe(1500);
    expect(b.startMs).toBe(500);
    expect(total(b.sliceFrom(0))).toBe(1000 * 32);
  });

  it('slices from an arbitrary position, mid-chunk and sample aligned', () => {
    const b = new AudioRingBuffer(10_000);
    b.push(Uint8Array.from({ length: 6400 }, (_, i) => i % 256)); // 200 ms
    const out = b.sliceFrom(50);
    expect(total(out)).toBe(6400 - 1600);
    expect(out[0]![0]).toBe(1600 % 256);
    expect(b.sliceFrom(200)).toEqual([]);
    expect(b.sliceFrom(999)).toEqual([]);
    const odd = b.sliceFrom(0.01); // 0.32 byte -> floor -> 0
    expect(total(odd)).toBe(6400);
  });

  it('returns chunks in order across chunk boundaries', () => {
    const b = new AudioRingBuffer(10_000);
    b.push(ms(100, 1));
    b.push(ms(100, 2));
    b.push(ms(100, 3));
    const out = b.sliceFrom(150);
    expect(out.map((c) => [c.length / 32, c[0]])).toEqual([[50, 2], [100, 3]]);
  });

  it('copies pushed data (the caller may reuse its buffer)', () => {
    const b = new AudioRingBuffer(1000);
    const src = ms(10, 7);
    b.push(src);
    src.fill(9);
    expect(b.sliceFrom(0)[0]![0]).toBe(7);
  });

  it('keeps only the tail of a single oversized chunk', () => {
    const b = new AudioRingBuffer(100);
    b.push(ms(300));
    expect(b.startMs).toBe(200);
    expect(total(b.sliceFrom(0))).toBe(100 * 32);
  });
});
