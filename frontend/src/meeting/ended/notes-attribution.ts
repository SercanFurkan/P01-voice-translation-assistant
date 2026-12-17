/**
 * Pure helpers that make the notes scannable: who stands behind a note item (derived from the transcript
 * segments it cites, no backend field needed) and where known speaker names appear inside note text.
 */
import type { SegmentId, SpeakerId, TranscriptSegment } from '@p01/shared';
import type { ResolvedSpeaker, SpeakerIndex } from '../../speakers/speaker-index';

/** Most speaker chips shown next to one item; the rest is summed up as "+N". */
export const MAX_ATTRIBUTED = 3;

export interface Attribution {
  /** Distinct current speakers (merges resolved), in the order they first speak in the cited segments. */
  speakers: ResolvedSpeaker[];
  /** How many more speakers there are beyond `speakers`. */
  extra: number;
  /** First cited segment that exists in the transcript: where a click on the item should land. */
  segmentId: SegmentId | null;
}

export type SegmentLookup = ReadonlyMap<SegmentId, TranscriptSegment>;

export function segmentLookup(segments: readonly TranscriptSegment[]): SegmentLookup {
  return new Map(segments.map((segment) => [segment.id, segment] as const));
}

interface Attributable {
  sourceSegmentIds?: readonly SegmentId[];
  /** v3 notes may carry the speakers directly; used when the cited segments say nothing. */
  speakerIds?: readonly SpeakerId[];
  ownerSpeakerId?: SpeakerId;
}

/** Who said a note item. Unknown segment ids and unresolvable speakers are skipped; the result may be empty. */
export function attributeItem(
  item: Attributable,
  segments: SegmentLookup | null,
  speakers: SpeakerIndex,
  limit: number = MAX_ATTRIBUTED,
): Attribution {
  const found = new Map<SpeakerId, ResolvedSpeaker>();
  let segmentId: SegmentId | null = null;
  const add = (id: SpeakerId | null | undefined) => {
    const speaker = speakers.resolve(id);
    if (speaker && !found.has(speaker.id)) found.set(speaker.id, speaker);
  };
  for (const id of item.sourceSegmentIds ?? []) {
    const segment = segments?.get(id);
    if (!segment) continue;
    segmentId ??= id;
    add(segment.speakerId);
  }
  if (found.size === 0) for (const id of item.speakerIds ?? []) add(id);
  const all = [...found.values()];
  const max = Math.max(0, Math.floor(limit));
  return { speakers: all.slice(0, max), extra: Math.max(0, all.length - max), segmentId };
}

/** The owner of an action item as a speaker (current name), or null when only free text is known. */
export function ownerSpeaker(item: { ownerSpeakerId?: SpeakerId }, speakers: SpeakerIndex): ResolvedSpeaker | null {
  return speakers.resolve(item.ownerSpeakerId);
}

/** Plain text of an attribution for exports: "Rita, Jason" or "Rita, Jason +2". */
export function attributionText(attribution: Attribution): string {
  const names = attribution.speakers.map((speaker) => speaker.name).join(', ');
  return attribution.extra > 0 && names ? `${names} +${attribution.extra}` : names;
}

export interface TextPart {
  text: string;
  /** The speaker whose name this part is; null for ordinary text. */
  speaker: ResolvedSpeaker | null;
}

const WORD_CHAR = /[\p{L}\p{N}\p{M}_]/u;

/**
 * Case folding that keeps the string length: Turkish dotted/dotless I variants (İ I ı i) all fold to "i",
 * so "İlker" matches "ilker" and "Irmak" matches "ırmak". Every other letter uses its simple lower case.
 */
function fold(text: string): string {
  let out = '';
  for (const ch of text) {
    if (ch === 'İ' || ch === 'I' || ch === 'ı') out += 'i';
    else {
      const lower = ch.toLowerCase();
      out += [...lower].length === 1 && lower.length === ch.length ? lower : ch;
    }
  }
  return out;
}

/**
 * Splits `text` around the names of speakers the user (or the platform) named. Matching is exact, case
 * insensitive and on whole words only ("Ali" is not found in "Alice" or "kalite"); no fuzzy matching.
 * Automatic names ("Speaker 2", "Me") are never highlighted. Longer names win over shorter ones.
 */
export function splitByNames(text: string, speakers: readonly ResolvedSpeaker[]): TextPart[] {
  const candidates = speakers
    .filter((speaker) => speaker.named && [...speaker.name.trim()].length >= 2)
    .map((speaker) => ({ speaker, folded: fold(speaker.name.trim()) }))
    .sort((a, b) => b.folded.length - a.folded.length);
  if (candidates.length === 0 || text === '') return [{ text, speaker: null }];

  // Folding is 1:1 per code point, so indexes in `chars` line up with indexes in `foldedChars`.
  const chars = [...text];
  const foldedChars = [...fold(text)];
  if (chars.length !== foldedChars.length) return [{ text, speaker: null }];
  const parts: TextPart[] = [];
  let plain = '';
  let i = 0;
  while (i < chars.length) {
    let hit: { speaker: ResolvedSpeaker; length: number } | null = null;
    if (i === 0 || !WORD_CHAR.test(chars[i - 1]!)) {
      for (const { speaker, folded } of candidates) {
        const wanted = [...folded];
        const end = i + wanted.length;
        if (end > chars.length) continue;
        if (!wanted.every((ch, k) => foldedChars[i + k] === ch)) continue;
        if (end < chars.length && WORD_CHAR.test(chars[end]!)) continue;
        hit = { speaker, length: wanted.length };
        break;
      }
    }
    if (hit) {
      if (plain) parts.push({ text: plain, speaker: null });
      plain = '';
      parts.push({ text: chars.slice(i, i + hit.length).join(''), speaker: hit.speaker });
      i += hit.length;
    } else {
      plain += chars[i];
      i += 1;
    }
  }
  if (plain) parts.push({ text: plain, speaker: null });
  return parts;
}
