/**
 * Pure speaker helpers (ARCHITECTURE §17.3 rule 4 / §17.8): root resolution, display names and colours.
 * Speaker ids are opaque. Nothing here parses them.
 */
import type { Speaker, SpeakerId } from '@p01/shared';
import { MAX_SPEAKER_NAME_LENGTH } from '@p01/shared';
import { copy } from '../copy/copy';

/** Number of fixed speaker colours (see speakers.css). */
export const SPEAKER_COLOR_COUNT = 8;

/** A speaker as the UI shows it: the root of a merge chain with its current name. */
export interface ResolvedSpeaker {
  /** Id of the root speaker (what a segment's speakerId resolves to). */
  id: SpeakerId;
  ordinal: number;
  /** User/platform name, or the automatic one ("Speaker 2", "Me"). Never empty. */
  name: string;
  /** True when the user (or the platform) named this speaker. */
  named: boolean;
  isLocalUser: boolean;
  /** 1..SPEAKER_COLOR_COUNT, stable for the whole session. */
  colorIndex: number;
}

export interface SpeakerIndex {
  /** Speakers that are not merged into another one, in ordinal order. */
  roots: readonly ResolvedSpeaker[];
  /** Resolves any speaker id (merged ones included). Null for an unknown id or none. */
  resolve(id: SpeakerId | null | undefined): ResolvedSpeaker | null;
  /** Current display name of the speaker an id resolves to. */
  name(id: SpeakerId | null | undefined): string | null;
}

export const EMPTY_SPEAKER_INDEX: SpeakerIndex = { roots: [], resolve: () => null, name: () => null };

/** Name shown when nobody renamed the speaker. Channel speakers ("Me", "Others") keep the server label. */
export function automaticName(speaker: Pick<Speaker, 'label' | 'ordinal' | 'origin'>): string {
  return speaker.origin === 'channel' ? speaker.label : copy.speakers.automaticName(speaker.ordinal);
}

function colorIndexFor(ordinal: number): number {
  const n = Number.isFinite(ordinal) && ordinal >= 1 ? Math.floor(ordinal) : 1;
  return ((n - 1) % SPEAKER_COLOR_COUNT) + 1;
}

function sameResolved(a: ResolvedSpeaker, b: ResolvedSpeaker): boolean {
  return (
    a.id === b.id &&
    a.ordinal === b.ordinal &&
    a.name === b.name &&
    a.named === b.named &&
    a.isLocalUser === b.isLocalUser &&
    a.colorIndex === b.colorIndex
  );
}

/**
 * Builds the index for a full speaker list. `previous` lets unchanged speakers keep the same object, so
 * memoised rows only re-render for the speakers that really changed.
 */
export function buildSpeakerIndex(speakers: readonly Speaker[], previous?: SpeakerIndex): SpeakerIndex {
  if (speakers.length === 0) return EMPTY_SPEAKER_INDEX;
  const byId = new Map<SpeakerId, Speaker>();
  for (const speaker of speakers) byId.set(speaker.id, speaker);

  // The server keeps chains flat, but follow them anyway (bounded, cycle safe).
  const rootOf = (id: SpeakerId): Speaker | null => {
    let current = byId.get(id);
    for (let hops = 0; current && current.mergedInto && hops <= byId.size; hops++) {
      const next = byId.get(current.mergedInto);
      if (!next) return current;
      current = next;
    }
    return current ?? null;
  };

  // Copy what is needed from `previous` now and drop it after the roots are built, so the returned
  // closures never keep a chain of older indexes alive.
  let previousRoots: Map<SpeakerId, ResolvedSpeaker> | null = new Map(
    (previous?.roots ?? []).map((root) => [root.id, root] as const),
  );
  const resolved = new Map<SpeakerId, ResolvedSpeaker>();
  const resolveRoot = (root: Speaker): ResolvedSpeaker => {
    const cached = resolved.get(root.id);
    if (cached) return cached;
    const trimmed = root.displayName?.trim();
    const next: ResolvedSpeaker = {
      id: root.id,
      ordinal: root.ordinal,
      name: trimmed ? trimmed : automaticName(root),
      named: Boolean(trimmed),
      isLocalUser: root.isLocalUser === true,
      colorIndex: colorIndexFor(root.ordinal),
    };
    const before = previousRoots?.get(root.id);
    const value = before && before.id === root.id && sameResolved(before, next) ? before : next;
    resolved.set(root.id, value);
    return value;
  };

  const roots = speakers
    .filter((speaker) => rootOf(speaker.id)?.id === speaker.id)
    .sort((a, b) => a.ordinal - b.ordinal)
    .map(resolveRoot);
  previousRoots = null;

  const resolve = (id: SpeakerId | null | undefined): ResolvedSpeaker | null => {
    if (!id) return null;
    const root = rootOf(id);
    return root ? resolveRoot(root) : null;
  };

  const sameRoots =
    previous && previous.roots.length === roots.length && previous.roots.every((speaker, i) => speaker === roots[i]);
  return {
    roots: sameRoots && previous ? previous.roots : roots,
    resolve,
    name: (id) => resolve(id)?.name ?? null,
  };
}

/** Result of checking a name typed by the user. `value` is what to send (null = reset to the automatic name). */
export type NameCheck = { ok: true; value: string | null } | { ok: false; error: 'too-long' | 'bad-chars' };

/** Bidi controls are refused by the server (§17.5 name rules). */
const BIDI_CONTROLS = /[\u202A-\u202E\u2066-\u2069]/;

/** Control characters (\p{Cc}) are refused too. */
const CONTROL_CHARS = /\p{Cc}/u;
/** A name needs at least one visible character (letter, number, punctuation or symbol). */
const VISIBLE_CHAR = /[\p{L}\p{N}\p{P}\p{S}]/u;

/** Trims; empty resets (null); more than 60 characters (code points) is refused. */
export function checkSpeakerName(input: string): NameCheck {
  const value = input.trim().normalize('NFC');
  if (value === '') return { ok: true, value: null };
  if (BIDI_CONTROLS.test(value) || CONTROL_CHARS.test(value) || !VISIBLE_CHAR.test(value)) return { ok: false, error: 'bad-chars' };
  if ([...value].length > MAX_SPEAKER_NAME_LENGTH) return { ok: false, error: 'too-long' };
  return { ok: true, value };
}

/** Owner of an action item: the speaker's CURRENT name when `ownerSpeakerId` resolves, else the text the notes carry. */
export function ownerLabel(
  item: { owner?: string | null; ownerSpeakerId?: SpeakerId },
  speakers: SpeakerIndex,
): string | null {
  const current = speakers.name(item.ownerSpeakerId);
  if (current) return current;
  const text = item.owner?.trim();
  return text ? text : null;
}

/** Distinct current names of the speakers behind a note item (merged speakers count once). Empty when none resolve. */
export function speakerNames(ids: readonly SpeakerId[] | undefined, speakers: SpeakerIndex): string[] {
  if (!ids || ids.length === 0) return [];
  const names: string[] = [];
  const seen = new Set<SpeakerId>();
  for (const id of ids) {
    const speaker = speakers.resolve(id);
    if (!speaker || seen.has(speaker.id)) continue;
    seen.add(speaker.id);
    names.push(speaker.name);
  }
  return names;
}
