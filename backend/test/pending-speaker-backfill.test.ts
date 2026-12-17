import { describe, expect, it } from 'vitest';
import { MAX_PENDING_BACKFILL_SEGMENTS, PENDING_BACKFILL_WINDOW_MS, PendingSpeakerBackfill } from '../src/session/pending-speaker-backfill';

describe('PendingSpeakerBackfill', () => {
  it('returns the remembered finals of the allocated label, oldest first, once', () => {
    const p = new PendingSpeakerBackfill();
    p.remember(0, '2', 'seg-000001', 700);
    p.remember(0, '3', 'seg-000002', 900);
    p.remember(0, '2', 'seg-000003', 1400);
    expect(p.take(0, '2', 1400)).toEqual(['seg-000001', 'seg-000003']);
    expect(p.take(0, '2', 1400)).toEqual([]);
    expect(p.size).toBe(1); // label 3 still waits
  });

  it('keys are stream-scoped: the same raw label of another stream is a different label', () => {
    const p = new PendingSpeakerBackfill();
    p.remember(0, '1', 'seg-000001', 500);
    p.remember(1, '1', 'seg-000002', 500);
    expect(p.take(1, '1', 600)).toEqual(['seg-000002']);
    expect(p.take(0, '1', 600)).toEqual(['seg-000001']);
  });

  it('drops entries that ended more than the window before the allocating final, on one clock for every stream', () => {
    const p = new PendingSpeakerBackfill();
    p.remember(0, '2', 'seg-000001', 1000);
    p.remember(1, '2', 'seg-000002', 5000);
    // Session timeline: a final of stream 1 far later also expires the old entry of stream 0.
    expect(p.take(1, '7', 1000 + PENDING_BACKFILL_WINDOW_MS + 1)).toEqual([]);
    expect(p.size).toBe(1);
    expect(p.take(1, '2', 5000 + PENDING_BACKFILL_WINDOW_MS)).toEqual(['seg-000002']); // exactly at the edge: kept
  });

  it('remembering also expires old entries (any stream), so a label that never qualifies leaks nothing', () => {
    const p = new PendingSpeakerBackfill();
    p.remember(0, '9', 'seg-000001', 100);
    p.remember(1, '8', 'seg-000002', 100 + PENDING_BACKFILL_WINDOW_MS + 1);
    expect(p.size).toBe(1);
  });

  it('is capped: the oldest entries go first', () => {
    const p = new PendingSpeakerBackfill(3);
    for (let i = 1; i <= 5; i++) p.remember(0, '2', `seg-00000${i}`, i * 100);
    expect(p.size).toBe(3);
    expect(p.take(0, '2', 600)).toEqual(['seg-000003', 'seg-000004', 'seg-000005']);
    expect(MAX_PENDING_BACKFILL_SEGMENTS).toBeGreaterThan(0);
  });

  it('ignores a duplicate segment id and clears everything', () => {
    const p = new PendingSpeakerBackfill();
    p.remember(0, '2', 'seg-000001', 100);
    p.remember(0, '2', 'seg-000001', 100);
    expect(p.size).toBe(1);
    p.clear();
    expect(p.size).toBe(0);
  });
});
