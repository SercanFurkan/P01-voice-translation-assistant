import { AUDIO_LEVELS_FRAME_MS, AUDIO_LEVEL_MAX_DBFS, AUDIO_LEVEL_MIN_DBFS, MAX_AUDIO_LEVELS_PER_MESSAGE } from '@p01/shared';

/** Ring size: the last 5 minutes of 100 ms frames (ARCHITECTURE §17.7). */
export const LEVEL_RING_FRAMES = (5 * 60_000) / AUDIO_LEVELS_FRAME_MS;
/** A message may start at most this far beyond the audio received so far. */
export const MAX_LEVELS_AHEAD_MS = 10_000;

const MISSING = 1; // any value > 0 is not a valid dBFS level

export interface LevelFrame {
  mic: number;
  tab: number;
}

export type LevelsRejection = 'frame_ms' | 'length' | 'range' | 'not_int' | 'order' | 'ahead';

/** Plain-object shape of an `audio.levels` message body (already type-checked or not: this validates it). */
export interface LevelsInput {
  fromMs: unknown;
  frameMs: unknown;
  mic: unknown;
  tab: unknown;
}

function isLevelArray(v: unknown): v is number[] {
  return Array.isArray(v);
}

/** Pure shape check shared by the guard and the timeline. Returns the reason a message is invalid, or null. */
export function checkLevelsShape(m: LevelsInput): LevelsRejection | null {
  if (m.frameMs !== AUDIO_LEVELS_FRAME_MS) return 'frame_ms';
  if (!isLevelArray(m.mic) || !isLevelArray(m.tab)) return 'length';
  if (m.mic.length !== m.tab.length || m.mic.length < 1 || m.mic.length > MAX_AUDIO_LEVELS_PER_MESSAGE) return 'length';
  const ok = (v: unknown) => Number.isInteger(v) && (v as number) >= AUDIO_LEVEL_MIN_DBFS && (v as number) <= AUDIO_LEVEL_MAX_DBFS;
  if (!m.mic.every(ok) || !m.tab.every(ok)) return 'range';
  if (!Number.isInteger(m.fromMs) || (m.fromMs as number) < 0) return 'not_int';
  return null;
}

/**
 * Bounded in-memory timeline of mic/tab levels for one session (ring of the last 5 min, 100 ms frames).
 * Never persisted and never logged: it holds nothing but integers and is dropped with the session.
 */
export class LevelTimeline {
  private readonly mic = new Int16Array(LEVEL_RING_FRAMES).fill(MISSING);
  private readonly tab = new Int16Array(LEVEL_RING_FRAMES).fill(MISSING);
  /** Next expected frame index (end of the previous message); 0 before the first message. */
  private nextFrame = 0;
  private received = false;

  get hasLevels(): boolean {
    return this.received;
  }

  /**
   * Accept one message. `audioMs` is the audio received so far. Returns null when stored, otherwise the reason it
   * was dropped (nothing changes on a rejection).
   */
  add(m: { fromMs: number; frameMs: unknown; mic: number[]; tab: number[] }, audioMs: number): LevelsRejection | null {
    const bad = checkLevelsShape(m);
    if (bad) return bad;
    const first = Math.round(m.fromMs / AUDIO_LEVELS_FRAME_MS);
    if (m.fromMs < this.nextFrame * AUDIO_LEVELS_FRAME_MS) return 'order';
    if (m.fromMs > audioMs + MAX_LEVELS_AHEAD_MS) return 'ahead';
    // A gap (client dropped frames) leaves the skipped frames missing.
    const gapStart = Math.max(this.nextFrame, first - LEVEL_RING_FRAMES);
    for (let f = gapStart; f < first; f++) this.clear(f);
    for (let i = 0; i < m.mic.length; i++) {
      const slot = (first + i) % LEVEL_RING_FRAMES;
      this.mic[slot] = m.mic[i]!;
      this.tab[slot] = m.tab[i]!;
    }
    this.nextFrame = first + m.mic.length;
    this.received = true;
    return null;
  }

  /** Frames covering [startMs, endMs); null for frames never received or already trimmed. */
  frames(startMs: number, endMs: number): Array<LevelFrame | null> {
    const first = Math.floor(Math.max(0, startMs) / AUDIO_LEVELS_FRAME_MS);
    const last = Math.max(first + 1, Math.ceil(endMs / AUDIO_LEVELS_FRAME_MS));
    const oldest = this.nextFrame - LEVEL_RING_FRAMES;
    const out: Array<LevelFrame | null> = [];
    for (let f = first; f < last; f++) {
      if (f >= this.nextFrame || f < oldest) {
        out.push(null);
        continue;
      }
      const slot = f % LEVEL_RING_FRAMES;
      const mic = this.mic[slot]!;
      out.push(mic === MISSING ? null : { mic, tab: this.tab[slot]! });
    }
    return out;
  }

  private clear(frame: number): void {
    const slot = frame % LEVEL_RING_FRAMES;
    this.mic[slot] = MISSING;
    this.tab[slot] = MISSING;
  }
}
