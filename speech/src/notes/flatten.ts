import type { MeetingNotes, NoteItem } from '@p01/shared';

export interface FlatItem {
  k: string;
  t: string;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/u;

/**
 * Flatten the translatable strings of final notes into `{k, t}` items (ARCHITECTURE §12.9):
 * title, overview, kw.N, kp.N, dec.N, ai.N.task, ai.N.owner, ai.N.due, oq.N, mo.N (moment text only).
 * Speaker ids (`speakerIds`, `ownerSpeakerId`) are never sent; `rebuildNotes` copies them.
 * Empty strings are skipped; owner only if non-null; due only if non-null and not an ISO date.
 */
export function flattenNotes(notes: MeetingNotes): FlatItem[] {
  const items: FlatItem[] = [];
  const add = (k: string, t: string | null): void => {
    if (t !== null && t.trim().length > 0) items.push({ k, t });
  };
  add('title', notes.title);
  add('overview', notes.overview);
  notes.keywords?.forEach((x, i) => add(`kw.${i}`, x));
  notes.keyPoints.forEach((x, i) => add(`kp.${i}`, x.text));
  notes.decisions.forEach((x, i) => add(`dec.${i}`, x.text));
  notes.actionItems.forEach((a, i) => {
    add(`ai.${i}.task`, a.task);
    // A speaker-attributed owner is a name taken from the speaker list: it is never translated.
    add(`ai.${i}.owner`, a.ownerSpeakerId !== undefined ? null : a.owner);
    add(`ai.${i}.due`, a.due !== null && ISO_DATE.test(a.due) ? null : a.due);
  });
  notes.openQuestions.forEach((x, i) => add(`oq.${i}`, x.text));
  notes.moments?.forEach((x, i) => add(`mo.${i}`, x.text));
  return items;
}

export interface RebuildResult {
  /** Structure of `source` with translated texts; missing/empty keys keep the source text. */
  notes: Pick<
    MeetingNotes,
    'title' | 'overview' | 'keywords' | 'keyPoints' | 'decisions' | 'actionItems' | 'openQuestions' | 'moments'
  >;
  /** Number of keys that were sent. */
  sent: number;
  /** Number of sent keys without a usable translation. */
  missing: number;
}

/** Rebuild the notes structure from `source` and the model's translated items. */
export function rebuildNotes(source: MeetingNotes, translated: ReadonlyArray<{ k?: unknown; t?: unknown }>): RebuildResult {
  const sentKeys = flattenNotes(source).map((i) => i.k);
  const map = new Map<string, string>();
  for (const item of translated) {
    if (typeof item?.k !== 'string' || typeof item.t !== 'string') continue;
    const t = item.t.trim();
    if (t.length > 0 && !map.has(item.k)) map.set(item.k, t);
  }
  const missing = sentKeys.filter((k) => !map.has(k)).length;
  const pick = (k: string, fallback: string): string => map.get(k) ?? fallback;
  const item = (x: NoteItem, text: string): NoteItem => ({
    text,
    sourceSegmentIds: [...x.sourceSegmentIds],
    ...(x.speakerIds ? { speakerIds: [...x.speakerIds] } : {}),
  });

  return {
    sent: sentKeys.length,
    missing,
    notes: {
      title: pick('title', source.title),
      overview: pick('overview', source.overview),
      ...(source.keywords ? { keywords: source.keywords.map((x, i) => pick(`kw.${i}`, x)) } : {}),
      keyPoints: source.keyPoints.map((x, i) => item(x, pick(`kp.${i}`, x.text))),
      decisions: source.decisions.map((x, i) => item(x, pick(`dec.${i}`, x.text))),
      actionItems: source.actionItems.map((a, i) => ({
        owner: a.owner === null ? null : pick(`ai.${i}.owner`, a.owner),
        task: pick(`ai.${i}.task`, a.task),
        due: a.due === null || ISO_DATE.test(a.due) ? a.due : pick(`ai.${i}.due`, a.due),
        sourceSegmentIds: [...a.sourceSegmentIds],
        ...(a.ownerSpeakerId !== undefined ? { ownerSpeakerId: a.ownerSpeakerId } : {}),
      })),
      openQuestions: source.openQuestions.map((x, i) => item(x, pick(`oq.${i}`, x.text))),
      // Text is translated; kind, time and sources are copied.
      ...(source.moments ? { moments: source.moments.map((m, i) => ({ text: pick(`mo.${i}`, m.text), kind: m.kind, atMs: m.atMs, sourceSegmentIds: [...m.sourceSegmentIds] })) } : {}),
    },
  };
}
