import type { SegmentId } from '@p01/shared';

/**
 * Most finals remembered while their label waits for MIN_SPEAKER_AUDIO_MS (all labels and streams together).
 * The oldest entry is dropped first.
 */
export const MAX_PENDING_BACKFILL_SEGMENTS = 64;
/**
 * A remembered final is only backfilled if it ended at most this long before the final that allocates its speaker
 * (session timeline: the supervisor already applied the stream offset, so every stream shares this clock). Older
 * entries are dropped, so a label that never reaches the threshold leaks nothing.
 */
export const PENDING_BACKFILL_WINDOW_MS = 120_000;

interface Entry {
  key: string;
  segmentId: SegmentId;
  endMs: number;
}

/**
 * Finals whose diarization label had no speaker yet (ARCHITECTURE §17.5 allocation threshold). When the label is
 * allocated, `take()` returns their ids so the session can attach the new speaker to them ("backfill"). Pure, no I/O,
 * one per session, in memory only. Keys are stream-scoped (`s<streamIndex>:<label>`) like the registry bindings.
 */
export class PendingSpeakerBackfill {
  private entries: Entry[] = [];

  constructor(
    private readonly maxEntries = MAX_PENDING_BACKFILL_SEGMENTS,
    private readonly windowMs = PENDING_BACKFILL_WINDOW_MS,
  ) {}

  get size(): number {
    return this.entries.length;
  }

  /** Remember a final that carried `label` in `streamIndex` but got no speaker. */
  remember(streamIndex: number, label: string, segmentId: SegmentId, endMs: number): void {
    this.prune(endMs);
    if (this.entries.some((e) => e.segmentId === segmentId)) return;
    this.entries.push({ key: keyOf(streamIndex, label), segmentId, endMs });
    if (this.entries.length > this.maxEntries) this.entries.splice(0, this.entries.length - this.maxEntries);
  }

  /**
   * The label was just allocated by a final that starts at `nowMs`: the remembered finals of that label (oldest first)
   * that ended within the window. They are forgotten, as are expired entries of every stream.
   */
  take(streamIndex: number, label: string, nowMs: number): SegmentId[] {
    this.prune(nowMs);
    const key = keyOf(streamIndex, label);
    const out = this.entries.filter((e) => e.key === key).map((e) => e.segmentId);
    this.entries = this.entries.filter((e) => e.key !== key);
    return out;
  }

  clear(): void {
    this.entries = [];
  }

  /**
   * Drop entries that ended more than the window before `nowMs`. All times are on the session timeline (finals reach
   * the session with the supervisor's stream offset applied), so one clock serves every stream.
   */
  private prune(nowMs: number): void {
    this.entries = this.entries.filter((e) => nowMs - e.endMs <= this.windowMs);
  }
}

function keyOf(streamIndex: number, label: string): string {
  return `s${streamIndex}:${label}`;
}
