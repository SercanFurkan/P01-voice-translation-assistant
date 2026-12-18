/**
 * Wall clock → session audio timeline (issue #3 phase A). The backend's timeline is "milliseconds of audio received"
 * (0 = first audio byte). Every sent frame is 100 ms of audio, so a wall-clock time maps to: audio sent at the latest
 * frame + time elapsed since that frame. Offline buffering does not break this: buffered frames are still sent later
 * and keep their place on the timeline; frames dropped by an overflowing buffer are taken off with `dropFrames`. Used for `meeting.speaking` once protocol v3 (issue #4) exists.
 */
export const FRAME_MS = 100;

export class SessionTimeline {
  private frames = 0;
  private anchorWallMs: number | null = null;

  /** Call when a frame is produced by the worklet (its audio ends at `wallMs`). */
  onFrame(wallMs: number): void {
    this.frames++;
    this.anchorWallMs = wallMs;
  }

  /**
   * Frames that were produced but never reach the server (the connection's offline buffer overflowed). The server counts
   * only the audio it receives, so they must not count here either, or every later `at` runs ahead.
   */
  dropFrames(count: number): void {
    if (count > 0) this.frames = Math.max(0, this.frames - count);
  }

  /** Timeline position of `wallMs`, or null before the first frame. Never negative. */
  toTimelineMs(wallMs: number): number | null {
    if (this.anchorWallMs === null) return null;
    return Math.max(0, this.frames * FRAME_MS + (wallMs - this.anchorWallMs));
  }
}
