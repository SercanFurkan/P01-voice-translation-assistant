import type { AudioSourceKind, SegmentSource } from '@p01/shared';
import type { LevelFrame } from './levels';

/** A frame is voiced when its louder source reaches this level (dBFS). */
export const VOICED_DBFS = -50;
/** Minimum share of the segment's frames that must have levels. */
export const MIN_COVERAGE = 0.6;
/** One source must beat the other by this much (dB) for a frame to count for it. */
export const DOMINANCE_DB = 6;
/**
 * Echo rule: when the tab is at least this far above the mic (dB), the mic only hears the speakers' echo. The frame
 * is counted as tab and the mic level in it is ignored.
 */
export const ECHO_DB = 15;
/** Share of voiced frames one source must dominate. */
export const DOMINANT_SHARE = 0.7;

export type FrameVerdict = 'mic' | 'tab' | 'mixed';

export function classifyFrame(frame: LevelFrame): FrameVerdict {
  const { mic, tab } = frame;
  if (tab - mic >= ECHO_DB) return 'tab';
  if (mic > tab + DOMINANCE_DB) return 'mic';
  if (tab > mic + DOMINANCE_DB) return 'tab';
  // Both sources active without either dominating: overlap.
  return 'mixed';
}

/**
 * Decide `mic` (local), `tab` (remote) or `mixed` for one final segment from its level frames (ARCHITECTURE §17.7).
 * Pure. `frames` are the frames covering the segment, null = no level for that frame.
 * Applied only when the session captures both sources: otherwise returns `fallback`.
 */
export function attributeSource(
  frames: ReadonlyArray<LevelFrame | null>,
  audioSources: readonly AudioSourceKind[],
  fallback: SegmentSource = 'mixed',
): SegmentSource {
  if (!audioSources.includes('mic') || !audioSources.includes('tab')) return fallback;
  if (frames.length === 0) return 'mixed';
  const present = frames.filter((f): f is LevelFrame => f !== null);
  if (present.length / frames.length < MIN_COVERAGE) return 'mixed';
  const voiced = present.filter((f) => Math.max(f.mic, f.tab) >= VOICED_DBFS);
  if (voiced.length === 0) return 'mixed';
  let mic = 0;
  let tab = 0;
  for (const f of voiced) {
    const v = classifyFrame(f);
    if (v === 'mic') mic++;
    else if (v === 'tab') tab++;
  }
  if (mic / voiced.length >= DOMINANT_SHARE) return 'mic';
  if (tab / voiced.length >= DOMINANT_SHARE) return 'tab';
  return 'mixed';
}
