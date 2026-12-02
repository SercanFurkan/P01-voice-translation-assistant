/**
 * Speaker naming from the meeting page (issue #3 phase B, ARCHITECTURE §16.3). Pure and deterministic.
 *
 * Diarization (issue #4) gives anonymous speakers ("Speaker 1"); the extension reports who the page shows as speaking
 * (`meeting.speaking`). For each speaker, sum the overlap of its segments with each name's speaking intervals and
 * propose that name when it has ≥ minShare of the speaker's overlapped time, ≥ minOverlapMs in total, and no other
 * speaker holds that name with a higher share. Manual names are never overwritten.
 *
 * Not wired yet: the speaker model and `speakers.update` come with issue #4. The types below are the minimum this
 * module needs; #4's types can be mapped onto them.
 */

export type SpeakerNameOrigin = 'auto' | 'platform' | 'manual';

export interface SpeakerInput {
  id: string;
  /** Current display name, e.g. "Speaker 1" or a name. */
  name: string;
  origin: SpeakerNameOrigin;
}

/** A diarized stretch of speech on the session audio timeline. */
export interface SpeechInterval {
  speakerId: string;
  startMs: number;
  endMs: number;
}

/** "The page showed `name` as speaking" (session timeline, before the offset). */
export interface PlatformSpeaking {
  name: string;
  startMs: number;
  endMs: number;
}

export interface NameMapperOptions {
  minShare: number;
  minOverlapMs: number;
  /** The page's indicator lags the audio: platform intervals are shifted back by this much. */
  offsetMs: number;
  /** Account user's name, for the "You" tile and the mic-dominant speaker. */
  selfName?: string | null;
  /** Speaker the STT marked as mostly from the mic (issue #4 hint), if any. */
  micSpeakerId?: string | null;
}

export interface NameProposal {
  speakerId: string;
  name: string;
  /** Share of this speaker's overlapped time that the name had. */
  share: number;
  overlapMs: number;
}

/** Names the platforms use for the local user's own tile. */
const SELF_TILE_NAMES = new Set(['you', 'sen', 'siz', 'ben', '(you)', 'you (presenting)']);

export function isSelfTile(name: string): boolean {
  return SELF_TILE_NAMES.has(name.trim().toLowerCase());
}

function overlap(a0: number, a1: number, b0: number, b1: number): number {
  return Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
}

/**
 * Returns the names to set (origin "platform"), sorted by speaker id. Speakers whose name would not change are
 * left out, so an empty result means "nothing to update".
 */
export function proposeSpeakerNames(
  speakers: readonly SpeakerInput[],
  speech: readonly SpeechInterval[],
  platform: readonly PlatformSpeaking[],
  opts: NameMapperOptions,
): NameProposal[] {
  const selfName = opts.selfName?.trim() || null;
  const shifted = platform
    .map((p) => ({ name: isSelfTile(p.name) && selfName ? selfName : p.name.trim(), startMs: p.startMs - opts.offsetMs, endMs: p.endMs - opts.offsetMs }))
    .filter((p) => p.name !== '' && !isSelfTile(p.name) && p.endMs > p.startMs);

  // speakerId -> name -> overlap ms
  const table = new Map<string, Map<string, number>>();
  for (const s of speech) {
    let row = table.get(s.speakerId);
    if (!row) table.set(s.speakerId, (row = new Map()));
    for (const p of shifted) {
      const ms = overlap(s.startMs, s.endMs, p.startMs, p.endMs);
      if (ms > 0) row.set(p.name, (row.get(p.name) ?? 0) + ms);
    }
  }

  // Best candidate per speaker.
  const best = new Map<string, NameProposal>();
  for (const [speakerId, row] of table) {
    const total = [...row.values()].reduce((a, b) => a + b, 0);
    if (total === 0) continue;
    // Deterministic: highest overlap, then name order.
    const [name, ms] = [...row.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]!;
    const share = ms / total;
    if (share >= opts.minShare && ms >= opts.minOverlapMs) best.set(speakerId, { speakerId, name, share, overlapMs: ms });
  }

  // One name, one speaker: the higher share wins (then more overlap, then id).
  const byName = new Map<string, NameProposal>();
  for (const p of [...best.values()].sort((a, b) => b.share - a.share || b.overlapMs - a.overlapMs || a.speakerId.localeCompare(b.speakerId))) {
    if (!byName.has(p.name)) byName.set(p.name, p);
  }
  const winners = new Map([...byName.values()].map((p) => [p.speakerId, p]));

  // The mic-dominant speaker is the account user, unless the platform data already named someone else for it.
  if (selfName && opts.micSpeakerId && !winners.has(opts.micSpeakerId) && ![...winners.values()].some((p) => p.name === selfName)) {
    winners.set(opts.micSpeakerId, { speakerId: opts.micSpeakerId, name: selfName, share: 1, overlapMs: 0 });
  }

  const bySpeaker = new Map(speakers.map((s) => [s.id, s]));
  return [...winners.values()]
    .filter((p) => {
      const s = bySpeaker.get(p.speakerId);
      return s !== undefined && s.origin !== 'manual' && s.name !== p.name;
    })
    .sort((a, b) => a.speakerId.localeCompare(b.speakerId));
}
