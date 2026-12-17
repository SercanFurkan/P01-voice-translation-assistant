import type { Speaker, SpeakerId } from '@p01/shared';

/** Calm colours for the speaker dots (panel.css defines --spk-1..8). */
export const SPEAKER_COLOR_COUNT = 8;

export interface SpeakerView {
  name: string;
  /** 1..SPEAKER_COLOR_COUNT, stable per root speaker. */
  colorIndex: number;
}

/**
 * Resolves a speaker id to what the panel shows: follows `mergedInto` chains (guarding against cycles),
 * then displayName, else the server label. Unknown or missing ids give null (the row shows no name).
 */
export function resolveSpeaker(speakers: readonly Speaker[], id: SpeakerId | null | undefined): SpeakerView | null {
  if (!id) return null;
  const byId = new Map(speakers.map((s) => [s.id, s]));
  let cur = byId.get(id);
  for (let hops = 0; cur && cur.mergedInto && hops < 32; hops++) {
    const next = byId.get(cur.mergedInto);
    if (!next) break;
    cur = next;
  }
  if (!cur) return null;
  const ordinal = Number.isFinite(cur.ordinal) && cur.ordinal >= 1 ? Math.floor(cur.ordinal) : 1;
  return {
    name: cur.displayName?.trim() || cur.label,
    colorIndex: ((ordinal - 1) % SPEAKER_COLOR_COUNT) + 1,
  };
}
