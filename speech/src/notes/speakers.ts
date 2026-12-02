import type { Speaker, SpeakerId, TranscriptSegment } from '@p01/shared';
import { isUsableSegment } from './compact';

/**
 * Speaker attribution for the notes prompts (ARCHITECTURE §15.4).
 * `ref` = index in `speakers` = the number the model sees in the `<speakers>` block.
 */
export interface Attribution {
  /** Root speakers in ordinal order; the position is the ref. */
  speakers: readonly Speaker[];
  /** Unique, unescaped prompt names, aligned with `speakers`. */
  names: readonly string[];
  refById: ReadonlyMap<SpeakerId, number>;
}

function oneLine(text: string): string {
  return text.replace(/\s+/gu, ' ').trim();
}

/**
 * Prompt names: `displayName ?? label`, one line, made unique by appending " (2)", " (3)" in ordinal order
 * (case-insensitive comparison, so "ayşe" and "Ayşe" are told apart too).
 */
export function promptNames(speakers: readonly Speaker[]): string[] {
  const used = new Set<string>();
  const counts = new Map<string, number>();
  return speakers.map((s) => {
    const base = oneLine(s.displayName ?? s.label) || oneLine(s.label) || `Speaker ${s.ordinal}`;
    let name = base;
    let n = counts.get(base.toLowerCase()) ?? 1;
    while (used.has(name.toLowerCase())) {
      n += 1;
      name = `${base} (${n})`;
    }
    counts.set(base.toLowerCase(), n);
    used.add(name.toLowerCase());
    return name;
  });
}

/**
 * Attribution mode is on iff `speakers` is non-empty AND at least one usable segment has a `speakerId` found in
 * it. Otherwise null: the request is then byte-identical to the one without speakers.
 */
export function buildAttribution(
  speakers: readonly Speaker[] | undefined,
  segments: readonly TranscriptSegment[],
): Attribution | null {
  if (!speakers || speakers.length === 0) return null;
  const ordered = [...speakers].sort((a, b) => a.ordinal - b.ordinal);
  const refById = new Map<SpeakerId, number>();
  ordered.forEach((s, i) => {
    if (!refById.has(s.id)) refById.set(s.id, i);
  });
  const used = segments.some((s) => isUsableSegment(s) && s.speakerId !== undefined && refById.has(s.speakerId));
  if (!used) return null;
  return { speakers: ordered, names: promptNames(ordered), refById };
}

/** Name of a speaker for a segment prefix, or undefined if the segment has no known speaker. */
export function speakerNameOf(attribution: Attribution, speakerId: SpeakerId | undefined): string | undefined {
  if (speakerId === undefined) return undefined;
  const ref = attribution.refById.get(speakerId);
  return ref === undefined ? undefined : attribution.names[ref];
}

/** Refs of the given ids: unknown dropped, de-duplicated, ascending (= ordinal order). */
export function refsOf(attribution: Attribution, ids: readonly SpeakerId[] | undefined): number[] {
  if (!ids) return [];
  const refs = new Set<number>();
  for (const id of ids) {
    const ref = attribution.refById.get(id);
    if (ref !== undefined) refs.add(ref);
  }
  return [...refs].sort((a, b) => a - b);
}

/** Ids of the given refs: non-integers / out of range dropped, de-duplicated, ordinal order. Empty if none. */
export function idsOfRefs(attribution: Attribution, refs: unknown): SpeakerId[] {
  if (!Array.isArray(refs)) return [];
  const set = new Set<number>();
  for (const r of refs) {
    if (typeof r === 'number' && Number.isInteger(r) && r >= 0 && r < attribution.speakers.length) set.add(r);
  }
  return [...set].sort((a, b) => a - b).map((r) => (attribution.speakers[r] as Speaker).id);
}

/** Appended to the system prompts in attribution mode only (ARCHITECTURE §15.4). */
export const SPEAKER_PROMPT_NOTE = [
  "Transcript lines may start with the speaker's name from <speakers>.",
  'Speaker labels come from automatic voice separation and can be wrong.',
  "actionItems.ownerRef = the <speakers> number of the person who committed to the task or was assigned it and accepted it",
  '("I will ..." means the speaker of that line); otherwise null.',
  'owner = that person\'s name as written in <speakers>, or a person/team named in the meeting who is not in <speakers>, otherwise null.',
  'Never guess an owner from who spoke most.',
  'speakerRefs = the <speakers> numbers of who said, proposed or asked the item (may be empty).',
].join(' ');
