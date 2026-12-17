import type { Speaker, SpeakerId } from '@p01/shared';

/** Calm colours for the speaker dots (panel.css defines --spk-1..8). */
export const SPEAKER_COLOR_COUNT = 8;

export interface SpeakerView {
  name: string;
  /** 1..SPEAKER_COLOR_COUNT, stable per root speaker. */
  colorIndex: number;
}

export type SpeakerViewMap = ReadonlyMap<SpeakerId, SpeakerView | null>;

function viewOf(byId: ReadonlyMap<SpeakerId, Speaker>, id: SpeakerId): SpeakerView | null {
  let cur = byId.get(id);
  for (let hops = 0; cur && cur.mergedInto && hops < 32; hops++) {
    const next = byId.get(cur.mergedInto);
    if (!next) break;
    cur = next;
  }
  if (!cur) return null;
  const ordinal = Number.isFinite(cur.ordinal) && cur.ordinal >= 1 ? Math.floor(cur.ordinal) : 1;
  // The panel is Turkish: automatic names are "Konuşmacı N"; channel speakers ("Me"/"Others") keep the server label.
  const automatic = cur.origin === 'channel' ? cur.label : `Konuşmacı ${ordinal}`;
  return { name: cur.displayName?.trim() || automatic, colorIndex: ((ordinal - 1) % SPEAKER_COLOR_COUNT) + 1 };
}

/** Builds id -> view for every speaker (merge chains followed, cycle-guarded). Build once per speaker list. */
export function buildSpeakerViews(speakers: readonly Speaker[]): SpeakerViewMap {
  const byId = new Map(speakers.map((s) => [s.id, s]));
  return new Map(speakers.map((s) => [s.id, viewOf(byId, s.id)]));
}

/** Unknown or missing ids give null (the row shows no name). */
export function resolveSpeaker(views: SpeakerViewMap, id: SpeakerId | null | undefined): SpeakerView | null {
  return id ? (views.get(id) ?? null) : null;
}
