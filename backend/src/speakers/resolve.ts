import type { Speaker, SpeakerId } from '@p01/shared';

/*
 * Pure read-side helpers for speakers (ARCHITECTURE §17.5, §17.8). Exporters, the notes wiring and the
 * document model of issue #7 use these and never their own resolution logic.
 *
 * Rule: root(id) = speakers[id].mergedInto ?? id (the server keeps chains flat);
 *       name(id) = root.displayName ?? root.label.
 * Segments keep their original speakerId forever; merges are resolved on read.
 */

export interface SpeakerIndex {
  /** The exact speaker with this id (not resolved), or undefined for an unknown id. */
  get(id: SpeakerId): Speaker | undefined;
  /** Id of the root speaker `id` was merged into (or `id` itself); undefined for an unknown id. */
  root(id: SpeakerId): SpeakerId | undefined;
  /** The root speaker object; undefined for an unknown id. */
  rootSpeaker(id: SpeakerId): Speaker | undefined;
  /** Current name of the root speaker (`displayName ?? label`); undefined for an unknown id. */
  name(id: SpeakerId): string | undefined;
  /** True when `id` resolves to a channel speaker ("Me" / "Others") that is not the local user, i.e. "Others". */
  isChannelRemote(id: SpeakerId): boolean;
}

/** Upper bound of hops followed while resolving; chains are flat, this only protects against a corrupt list. */
const MAX_HOPS = 8;

export function speakerIndex(speakers: readonly Speaker[]): SpeakerIndex {
  const byId = new Map<SpeakerId, Speaker>();
  for (const s of speakers) byId.set(s.id, s);

  const rootSpeaker = (id: SpeakerId): Speaker | undefined => {
    let cur = byId.get(id);
    for (let hops = 0; cur && cur.mergedInto !== null && hops < MAX_HOPS; hops++) {
      const next = byId.get(cur.mergedInto);
      if (!next) return cur; // dangling pointer: the speaker stands for itself
      cur = next;
    }
    return cur;
  };

  return {
    get: (id) => byId.get(id),
    rootSpeaker,
    root: (id) => rootSpeaker(id)?.id,
    name: (id) => {
      const r = rootSpeaker(id);
      return r ? (r.displayName ?? r.label) : undefined;
    },
    isChannelRemote: (id) => {
      const r = rootSpeaker(id);
      return r !== undefined && r.origin === 'channel' && r.isLocalUser !== true;
    },
  };
}

/**
 * Root speakers referenced by at least one segment, in ordinal order. Unknown ids are ignored.
 * This is the list that is shown in export headers and sent to the notes generator.
 */
export function activeSpeakers(speakers: readonly Speaker[], segments: ReadonlyArray<{ speakerId?: SpeakerId }>): Speaker[] {
  const index = speakerIndex(speakers);
  const roots = new Set<SpeakerId>();
  for (const seg of segments) {
    if (seg.speakerId === undefined) continue;
    const root = index.root(seg.speakerId);
    if (root !== undefined) roots.add(root);
  }
  return speakers.filter((s) => roots.has(s.id)).sort((a, b) => a.ordinal - b.ordinal);
}

/**
 * Root of `id` for notes attribution, or undefined when it is unknown or a channel speaker ("Me" / "Others",
 * ARCHITECTURE §17.7). Channel speakers say where the audio came from, not who spoke, so they never reach the notes
 * model. A channel speaker the user renamed or merged into someone has another origin and counts as a real speaker.
 */
function notesRoot(index: SpeakerIndex, id: SpeakerId): SpeakerId | undefined {
  const root = index.rootSpeaker(id);
  return root === undefined || root.origin === 'channel' ? undefined : root.id;
}

/**
 * What a notes request carries (ARCHITECTURE §17.5): copies of the segments whose `speakerId` is resolved to the
 * root, and the root speakers they reference. Stored segments never change. When no segment references a known
 * speaker the copies carry no `speakerId` at all and `speakers` is empty, so the request is byte-identical to a
 * request of a session without speakers.
 */
export function attributeSegments<T extends { speakerId?: SpeakerId }>(
  speakers: readonly Speaker[],
  segments: readonly T[],
): { segments: T[]; speakers: Speaker[] } {
  const index = speakerIndex(speakers);
  const out = segments.map((seg) => {
    const { speakerId, ...rest } = seg;
    const root = speakerId === undefined ? undefined : notesRoot(index, speakerId);
    return (root === undefined ? rest : { ...rest, speakerId: root }) as T;
  });
  const notable = speakers.filter((s) => s.origin !== 'channel');
  return { segments: out, speakers: activeSpeakers(notable, out) };
}

type NotesLike = {
  keyPoints: Array<{ speakerIds?: SpeakerId[] }>;
  decisions: Array<{ speakerIds?: SpeakerId[] }>;
  openQuestions: Array<{ speakerIds?: SpeakerId[] }>;
  actionItems: Array<{ ownerSpeakerId?: SpeakerId }>;
};

/**
 * Resolve the speaker ids inside notes to roots (in place, for a copy the caller owns): `speakerIds` are mapped,
 * de-duplicated and unknown ones dropped (an empty list is removed); an unknown `ownerSpeakerId` is removed.
 */
export function resolveNotesSpeakers<N extends NotesLike>(notes: N, speakers: readonly Speaker[]): N {
  const index = speakerIndex(speakers);
  for (const list of [notes.keyPoints, notes.decisions, notes.openQuestions]) {
    for (const item of list) {
      if (item.speakerIds === undefined) continue;
      const roots = [...new Set(item.speakerIds.map((id) => notesRoot(index, id)).filter((r): r is SpeakerId => r !== undefined))];
      if (roots.length > 0) item.speakerIds = roots;
      else delete item.speakerIds;
    }
  }
  for (const item of notes.actionItems) {
    if (item.ownerSpeakerId === undefined) continue;
    const root = notesRoot(index, item.ownerSpeakerId);
    if (root !== undefined) item.ownerSpeakerId = root;
    else delete item.ownerSpeakerId;
  }
  return notes;
}

/**
 * The speaker directory of the server-side exports (PDF, DOCX, NotebookLM ZIP; ARCHITECTURE §13.7, §17.8): current
 * root names by segment id, versioned by `speakersRevision` so a rename or merge changes the export cache key.
 * Null for sessions without speakers, which keeps those exports exactly as before.
 */
export function exportSpeakerDirectory(view: {
  speakers: readonly Speaker[];
  speakersRevision: number;
  segments: ReadonlyArray<{ id: string; speakerId?: SpeakerId }>;
}): {
  version: number;
  nameFor(segmentId: string): string | null;
  speakerName(speakerId: string): string | undefined;
  isChannelRemote(speakerId: string): boolean;
} | null {
  if (view.speakers.length === 0) return null;
  const index = speakerIndex(view.speakers);
  const bySegment = new Map<string, SpeakerId>();
  for (const s of view.segments) if (s.speakerId !== undefined) bySegment.set(s.id, s.speakerId);
  return {
    version: view.speakersRevision,
    speakerName: (speakerId) => index.name(speakerId),
    isChannelRemote: (speakerId) => index.isChannelRemote(speakerId),
    nameFor: (segmentId) => {
      const id = bySegment.get(segmentId);
      return id === undefined ? null : (index.name(id) ?? null);
    },
  };
}
