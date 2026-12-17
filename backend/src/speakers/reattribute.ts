import type { PostDiarizationToken, SegmentId, Speaker, SpeakerId, TranscriptSegment } from '@p01/shared';
import { MIN_SPEAKER_AUDIO_MS } from './registry';
import { speakerIndex } from './resolve';

/*
 * Post-meeting re-attribution (ARCHITECTURE §17.13), pure. Input: the stored segments and speakers of an ended
 * session and the labelled tokens of a file transcription of the whole session audio (session-timeline ms).
 * Output: a plan the session applies through its registry. Segment text, ids and translations are never touched.
 *
 * Rules:
 * - A provider label is a cluster only with ≥ MIN_SPEAKER_AUDIO_MS of token audio (same rule as live, §17.5);
 *   tokens of smaller labels are ignored.
 * - Eligible segments: no speaker yet, or a speaker whose root came from diarization. A segment of a channel
 *   speaker ("Me" / "Others", origin or base origin `channel`) is never changed and never counted.
 * - A segment's cluster = the label with the most token audio inside [startMs, endMs] (ties: first heard in the
 *   segment). A segment without labelled audio keeps its speaker.
 * - Clusters reuse live speakers one to one, greedily by overlap (largest first), so a live speaker's id and its
 *   manual / platform name go to the cluster that best covers its audio. Clusters without a live partner get new
 *   speakers, in order of first appearance. A live root left without a partner is merged into the speaker of its
 *   best-overlapping cluster (old ids keep resolving to the right person, no empty speakers remain).
 * - Meeting platform speakers (`fixedSpeakerIds`, ARCHITECTURE §16.5) keep their segments and are never merged away.
 *   A cluster whose audio inside platform-attributed segments belongs to one platform speaker (≥ 60 %, ≥ 3 s) is that
 *   person: it takes the platform speaker's id, so the person's remaining (diarization) segments join them.
 */

/** A cluster joins a platform speaker with at least this share of its audio inside platform segments ... */
export const PLATFORM_CLUSTER_MIN_SHARE = 0.6;
/** ... and at least this much of it. */
export const PLATFORM_CLUSTER_MIN_MS = 3000;

export interface ReattributionInput {
  segments: readonly TranscriptSegment[];
  /** All speakers of the session (merged included). */
  speakers: readonly Speaker[];
  tokens: readonly PostDiarizationToken[];
  minSpeakerAudioMs?: number;
  /** Speakers that stand for a meeting participant (§16.5): their segments stay, they are never merged away. */
  fixedSpeakerIds?: ReadonlySet<SpeakerId>;
}

export interface Cluster {
  label: string;
  /** Token audio of the label in the whole recording. */
  audioMs: number;
  /** Earliest token start. */
  firstMs: number;
  /** Live root speaker whose id (and name) the cluster takes over; null = allocate a new speaker. */
  reuse: SpeakerId | null;
}

export interface ReattributionPlan {
  /** Usable clusters, first appearance order. Empty = nothing to do (no labels in the result). */
  clusters: Cluster[];
  /** Eligible segment -> cluster label (only segments with labelled audio). */
  segmentLabels: Map<SegmentId, string>;
  /** Live roots without a partner -> cluster label whose speaker they are merged into. */
  merges: Array<{ from: SpeakerId; label: string }>;
}

function overlap(a0: number, a1: number, b0: number, b1: number): number {
  return Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
}

export function planReattribution(input: ReattributionInput): ReattributionPlan {
  const minMs = input.minSpeakerAudioMs ?? MIN_SPEAKER_AUDIO_MS;
  const index = speakerIndex(input.speakers);
  const isChannel = (id: SpeakerId): boolean => index.rootSpeaker(id)?.origin === 'channel' || index.get(id)?.origin === 'channel';
  const fixed = input.fixedSpeakerIds ?? new Set<SpeakerId>();
  /** The platform speaker a segment belongs to (its root, or the speaker itself), or undefined. */
  const fixedOf = (id: SpeakerId): SpeakerId | undefined => {
    const root = index.root(id);
    if (root !== undefined && fixed.has(root)) return root;
    return fixed.has(id) ? id : undefined;
  };

  // 1. Clusters by total token audio.
  const totals = new Map<string, { audioMs: number; firstMs: number }>();
  for (const t of input.tokens) {
    const cur = totals.get(t.speaker) ?? { audioMs: 0, firstMs: t.startMs };
    cur.audioMs += Math.max(0, t.endMs - t.startMs);
    cur.firstMs = Math.min(cur.firstMs, t.startMs);
    totals.set(t.speaker, cur);
  }
  const usable = new Set([...totals].filter(([, v]) => v.audioMs >= minMs).map(([k]) => k));
  const tokens = input.tokens.filter((t) => usable.has(t.speaker) && t.endMs > t.startMs).sort((a, b) => a.startMs - b.startMs);

  // 2. Majority label per eligible segment; overlap matrix live root x label.
  const segmentLabels = new Map<SegmentId, string>();
  const matrix = new Map<SpeakerId, Map<string, number>>();
  /** label -> platform speaker -> token audio inside that speaker's segments. */
  const onPlatform = new Map<string, Map<SpeakerId, number>>();
  const considered = input.segments
    .filter((s) => s.speakerId === undefined || !isChannel(s.speakerId))
    .slice()
    .sort((a, b) => a.startMs - b.startMs);
  let from = 0;
  for (const seg of considered) {
    while (from < tokens.length && tokens[from]!.endMs <= seg.startMs) from++;
    const perLabel = new Map<string, number>();
    for (let i = from; i < tokens.length && tokens[i]!.startMs < seg.endMs; i++) {
      const t = tokens[i]!;
      const ms = overlap(seg.startMs, seg.endMs, t.startMs, t.endMs);
      if (ms > 0) perLabel.set(t.speaker, (perLabel.get(t.speaker) ?? 0) + ms);
    }
    const platformSpeaker = seg.speakerId !== undefined ? fixedOf(seg.speakerId) : undefined;
    if (platformSpeaker !== undefined) {
      // Not eligible: only evidence of which cluster is which participant.
      for (const [label, ms] of perLabel) {
        const row = onPlatform.get(label) ?? new Map<SpeakerId, number>();
        row.set(platformSpeaker, (row.get(platformSpeaker) ?? 0) + ms);
        onPlatform.set(label, row);
      }
      continue;
    }
    let best: string | null = null;
    let bestMs = 0;
    for (const [label, ms] of perLabel) if (ms > bestMs) [best, bestMs] = [label, ms]; // Map order = first heard
    if (best === null) continue;
    segmentLabels.set(seg.id, best);
    const root = seg.speakerId !== undefined ? index.root(seg.speakerId) : undefined;
    if (root === undefined) continue;
    const row = matrix.get(root) ?? new Map<string, number>();
    for (const [label, ms] of perLabel) row.set(label, (row.get(label) ?? 0) + ms);
    matrix.set(root, row);
  }

  // Only labels that own at least one segment become speakers (a label heard only where no segment exists, e.g. audio
  // the live STT lost, would be an empty speaker). Known before pairing, so that a live speaker is never "taken" by a
  // label that is then dropped (it would vanish, manual name included).
  const owning = new Set(segmentLabels.values());

  // 3. Clusters that are a meeting participant take that participant's speaker (many clusters may join one).
  const ordinal = (id: SpeakerId): number => index.get(id)?.ordinal ?? Number.MAX_SAFE_INTEGER;
  const reuseOf = new Map<string, SpeakerId>();
  for (const [label, row] of onPlatform) {
    const total = [...row.values()].reduce((a, b) => a + b, 0);
    const [best, ms] = [...row].sort((a, b) => b[1] - a[1] || ordinal(a[0]) - ordinal(b[0]))[0]!;
    if (owning.has(label) && ms >= PLATFORM_CLUSTER_MIN_MS && ms / total >= PLATFORM_CLUSTER_MIN_SHARE) reuseOf.set(label, best);
  }

  // 4. Greedy one-to-one reuse of live speakers by overlap (ties: lower live ordinal, then earlier cluster).
  const clusterOrder = [...usable].filter((label) => owning.has(label)).sort((a, b) => totals.get(a)!.firstMs - totals.get(b)!.firstMs || (a < b ? -1 : 1));
  const rank = new Map(clusterOrder.map((l, i) => [l, i]));
  const pairs: Array<{ live: SpeakerId; label: string; ms: number }> = [];
  for (const [live, row] of matrix) for (const [label, ms] of row) if (ms > 0 && owning.has(label)) pairs.push({ live, label, ms });
  pairs.sort((a, b) => b.ms - a.ms || ordinal(a.live) - ordinal(b.live) || rank.get(a.label)! - rank.get(b.label)!);
  const taken = new Set<SpeakerId>();
  for (const p of pairs) {
    if (taken.has(p.live) || reuseOf.has(p.label)) continue;
    taken.add(p.live);
    reuseOf.set(p.label, p.live);
  }

  // 5. Live roots without a partner follow their best cluster (into a platform speaker too, never out of one).
  const merges: Array<{ from: SpeakerId; label: string }> = [];
  for (const [live, row] of [...matrix].sort((a, b) => ordinal(a[0]) - ordinal(b[0]))) {
    if (taken.has(live)) continue;
    let best: string | null = null;
    let bestMs = 0;
    for (const label of clusterOrder) {
      const ms = row.get(label) ?? 0;
      if (ms > bestMs) [best, bestMs] = [label, ms];
    }
    if (best !== null) merges.push({ from: live, label: best });
  }

  const clusters = clusterOrder.map((label) => ({ label, audioMs: totals.get(label)!.audioMs, firstMs: totals.get(label)!.firstMs, reuse: reuseOf.get(label) ?? null }));
  return { clusters, segmentLabels, merges };
}
