/**
 * Wall clock → session audio timeline (issue #3 phase A). The backend's timeline is "milliseconds of audio received"
 * (0 = first audio byte). Every sent frame is 100 ms of audio, so a wall-clock time maps to: audio sent at the latest
 * frame + time elapsed since that frame. Offline buffering does not break this: buffered frames are still sent later
 * and keep their place on the timeline. Used for `meeting.speaking` once protocol v3 (issue #4) exists.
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

  /** Timeline position of `wallMs`, or null before the first frame. Never negative. */
  toTimelineMs(wallMs: number): number | null {
    if (this.anchorWallMs === null) return null;
    return Math.max(0, this.frames * FRAME_MS + (wallMs - this.anchorWallMs));
  }
}
