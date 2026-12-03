import type { SegmentSource, SpeakerId } from '@p01/shared';

/** A speaker is the local user at this mic share (duration-weighted) ... */
export const LOCAL_USER_MIN_SHARE = 0.8;
/** ... over at least this much speech. */
export const LOCAL_USER_MIN_SPEECH_MS = 20_000;
/** The flag moves from the current holder only to a candidate whose mic share is higher by this much (hysteresis). */
export const LOCAL_USER_SWITCH_MARGIN = 0.1;

/** Which synthetic channel speaker a source maps to when diarization is off; `null` = no speaker. */
export function channelFor(source: SegmentSource): 'me' | 'others' | null {
  if (source === 'mic') return 'me';
  if (source === 'tab') return 'others';
  return null;
}

/**
 * Per-speaker duration tallies for the "diarization on" local-user rule. Pure bookkeeping: speaker ids are
 * resolved to merge roots by the caller at evaluation time.
 */
export class LocalUserTracker {
  private readonly totals = new Map<SpeakerId, { micMs: number; totalMs: number }>();

  add(speakerId: SpeakerId, source: SegmentSource, durationMs: number): void {
    if (!(durationMs > 0)) return;
    const t = this.totals.get(speakerId) ?? { micMs: 0, totalMs: 0 };
    t.totalMs += durationMs;
    if (source === 'mic') t.micMs += durationMs;
    this.totals.set(speakerId, t);
  }

  /**
   * The root with the highest mic share, if it has >= 80% over >= 20 s of speech; otherwise null. `current` is the
   * root that holds the flag now: it keeps it unless another candidate beats its share by LOCAL_USER_SWITCH_MARGIN.
   */
  candidate(rootOf: (id: SpeakerId) => SpeakerId | undefined, current: SpeakerId | null = null): SpeakerId | null {
    const byRoot = new Map<SpeakerId, { micMs: number; totalMs: number }>();
    for (const [id, t] of this.totals) {
      const root = rootOf(id);
      if (root === undefined) continue;
      const agg = byRoot.get(root) ?? { micMs: 0, totalMs: 0 };
      agg.micMs += t.micMs;
      agg.totalMs += t.totalMs;
      byRoot.set(root, agg);
    }
    let best: SpeakerId | null = null;
    let bestShare = 0;
    let currentShare: number | null = null;
    for (const [root, t] of byRoot) {
      if (t.totalMs < LOCAL_USER_MIN_SPEECH_MS) continue;
      const share = t.micMs / t.totalMs;
      if (share < LOCAL_USER_MIN_SHARE) continue;
      if (root === current) currentShare = share;
      if (share > bestShare) {
        best = root;
        bestShare = share;
      }
    }
    // The epsilon keeps an exact 10-point lead (0.95 - 0.85 in floats) on the switching side.
    if (current !== null && currentShare !== null && best !== current && bestShare - currentShare < LOCAL_USER_SWITCH_MARGIN - 1e-9) return current;
    return best;
  }
}
