import { describe, expect, it } from 'vitest';
import type { PostDiarizationToken, Speaker, TranscriptSegment } from '@p01/shared';
import { planReattribution } from '../src/speakers/reattribute';

const spk = (n: number, over: Partial<Speaker> = {}): Speaker => ({
  id: `spk-${n}`,
  ordinal: n,
  label: `Speaker ${n}`,
  displayName: null,
  origin: 'diarization',
  mergedInto: null,
  ...over,
});

const seg = (i: number, speakerId?: string, startMs = i * 2000, endMs = startMs + 2000): TranscriptSegment => ({
  id: `seg-${String(i + 1).padStart(6, '0')}`,
  index: i,
  text: `line ${i}`,
  language: 'en',
  startMs,
  endMs,
  source: 'mic',
  translation: { status: 'done', language: 'tr', text: `satır ${i}` },
  finalizedAt: '2026-12-17T10:00:00.000Z',
  ...(speakerId !== undefined ? { speakerId } : {}),
});

/** One token over the inner 1800 ms of segment i. */
const tok = (i: number, speaker: string): PostDiarizationToken => ({ startMs: i * 2000 + 100, endMs: i * 2000 + 1900, speaker });

describe('planReattribution', () => {
  it('6 clusters where live had 4: one-to-one reuse by overlap, new speakers in first-heard order', () => {
    const live = ['spk-1', 'spk-1', 'spk-2', 'spk-2', 'spk-3', 'spk-4', 'spk-1', 'spk-1', 'spk-2', 'spk-2', 'spk-3', 'spk-4'];
    const truth = ['R', 'S', 'T', 'U', 'V', 'W', 'R', 'S', 'T', 'U', 'V', 'W'];
    const plan = planReattribution({
      segments: live.map((id, i) => seg(i, id)),
      speakers: [spk(1), spk(2), spk(3), spk(4)],
      tokens: truth.map((label, i) => tok(i, label)),
    });
    expect(plan.clusters.map((c) => [c.label, c.reuse])).toEqual([
      ['R', 'spk-1'],
      ['S', null],
      ['T', 'spk-2'],
      ['U', null],
      ['V', 'spk-3'],
      ['W', 'spk-4'],
    ]);
    expect([...plan.segmentLabels.values()]).toEqual(truth);
    expect(plan.merges).toEqual([]);
  });

  it('the majority by token audio wins inside a segment; unlabelled segments are left out', () => {
    const plan = planReattribution({
      segments: [seg(0, 'spk-1'), seg(1, 'spk-1')],
      speakers: [spk(1)],
      tokens: [
        { startMs: 0, endMs: 700, speaker: 'A' },
        { startMs: 700, endMs: 2000, speaker: 'B' },
        { startMs: 5000, endMs: 7000, speaker: 'A' },
        { startMs: 9000, endMs: 10_000, speaker: 'B' },
      ],
    });
    expect(plan.segmentLabels.get('seg-000001')).toBe('B');
    expect(plan.segmentLabels.has('seg-000002')).toBe(false);
  });

  it('labels below MIN_SPEAKER_AUDIO_MS are ignored', () => {
    const plan = planReattribution({
      segments: [seg(0, 'spk-1'), seg(1, 'spk-1')],
      speakers: [spk(1)],
      tokens: [tok(0, 'A'), { startMs: 2100, endMs: 2500, speaker: 'stray' }, { startMs: 2500, endMs: 3900, speaker: 'A' }],
    });
    expect(plan.clusters.map((c) => c.label)).toEqual(['A']);
    expect(plan.segmentLabels.get('seg-000002')).toBe('A');
  });

  it('a live speaker without a partner is merged into its best cluster (reconnect split one person)', () => {
    const plan = planReattribution({
      segments: [seg(0, 'spk-1'), seg(1, 'spk-2'), seg(2, 'spk-3'), seg(3, 'spk-2')],
      speakers: [spk(1), spk(2), spk(3, { displayName: 'Ayşe', origin: 'manual' })],
      tokens: [tok(0, 'A'), tok(1, 'B'), tok(2, 'A'), tok(3, 'B')],
    });
    expect(plan.clusters.map((c) => [c.label, c.reuse])).toEqual([
      ['A', 'spk-1'],
      ['B', 'spk-2'],
    ]);
    expect(plan.merges).toEqual([{ from: 'spk-3', label: 'A' }]);
  });

  it('segments without a speaker get one; merged live speakers count as their root', () => {
    const plan = planReattribution({
      segments: [seg(0), seg(1, 'spk-2'), seg(2, 'spk-1')],
      speakers: [spk(1), spk(2, { mergedInto: 'spk-1' })],
      tokens: [tok(0, 'A'), tok(1, 'A'), tok(2, 'A')],
    });
    expect(plan.clusters).toEqual([{ label: 'A', audioMs: 5400, firstMs: 100, reuse: 'spk-1' }]);
    expect(plan.segmentLabels.size).toBe(3);
  });

  it('channel speakers are never touched or counted', () => {
    const plan = planReattribution({
      segments: [seg(0, 'spk-1'), seg(1, 'spk-2')],
      speakers: [spk(1, { label: 'Me', origin: 'channel', isLocalUser: true }), spk(2)],
      tokens: [tok(0, 'A'), tok(1, 'A')],
    });
    expect(plan.segmentLabels.has('seg-000001')).toBe(false);
    expect(plan.clusters.map((c) => c.reuse)).toEqual(['spk-2']);
  });

  it('a label heard only where there is no segment is not a speaker; no tokens = empty plan', () => {
    const plan = planReattribution({
      segments: [seg(0, 'spk-1')],
      speakers: [spk(1)],
      tokens: [tok(0, 'A'), { startMs: 10_000, endMs: 14_000, speaker: 'ghost' }],
    });
    expect(plan.clusters.map((c) => c.label)).toEqual(['A']);
    expect(planReattribution({ segments: [seg(0, 'spk-1')], speakers: [spk(1)], tokens: [] }).clusters).toEqual([]);
  });

  describe('meeting platform speakers (§16.5)', () => {
    it('platform segments are never re-labelled; a cluster that is the participant takes the platform speaker', () => {
      // spk-1 = platform (Ayşe). Segments 0-1 platform, 2-3 diarization spk-2 but really Ayşe (cluster A), 4-5 spk-2 = B.
      const plan = planReattribution({
        segments: [seg(0, 'spk-1'), seg(1, 'spk-1'), seg(2, 'spk-2'), seg(3, 'spk-2'), seg(4, 'spk-2'), seg(5, 'spk-2')],
        speakers: [spk(1, { origin: 'platform', displayName: 'Ayşe' }), spk(2)],
        tokens: ['A', 'A', 'A', 'A', 'B', 'B'].map((label, i) => tok(i, label)),
        fixedSpeakerIds: new Set(['spk-1']),
      });
      expect([...plan.segmentLabels.keys()]).toEqual(['seg-000003', 'seg-000004', 'seg-000005', 'seg-000006']);
      expect(plan.clusters.map((c) => [c.label, c.reuse])).toEqual([
        ['A', 'spk-1'],
        ['B', 'spk-2'],
      ]);
      expect(plan.merges).toEqual([]);
    });

    it('a platform speaker is never merged away, even without any eligible segment', () => {
      const plan = planReattribution({
        segments: [seg(0, 'spk-1'), seg(1, 'spk-1'), seg(2, 'spk-2')],
        speakers: [spk(1, { origin: 'platform' }), spk(2)],
        tokens: ['A', 'A', 'A'].map((label, i) => tok(i, label)),
        fixedSpeakerIds: new Set(['spk-1']),
      });
      expect(plan.merges.some((m) => m.from === 'spk-1')).toBe(false);
      expect(plan.clusters).toEqual([expect.objectContaining({ label: 'A', reuse: 'spk-1' })]);
    });

    it('too little evidence (< 3 s inside platform segments): the cluster is an ordinary one', () => {
      const plan = planReattribution({
        segments: [seg(0, 'spk-1'), seg(1, 'spk-2'), seg(2, 'spk-2')],
        speakers: [spk(1, { origin: 'platform' }), spk(2)],
        tokens: ['A', 'A', 'A'].map((label, i) => tok(i, label)),
        fixedSpeakerIds: new Set(['spk-1']),
      });
      expect(plan.clusters.map((c) => [c.label, c.reuse])).toEqual([['A', 'spk-2']]);
    });
  });

  it('a live speaker is never taken by a label that owns no segment (review: manual "Rita" must not vanish)', () => {
    // spk-1: all A. spk-2 (manual Rita): mostly A plus 10 ms of Z; Z owns no segment.
    const plan = planReattribution({
      segments: [seg(0, 'spk-1'), seg(1, 'spk-1'), seg(2, 'spk-2'), seg(3, 'spk-2'), seg(4, 'spk-1')],
      speakers: [spk(1), spk(2, { origin: 'manual', displayName: 'Rita' })],
      tokens: [
        tok(0, 'A'),
        tok(1, 'A'),
        { startMs: 4000, endMs: 5990, speaker: 'A' },
        { startMs: 5990, endMs: 6000, speaker: 'Z' },
        tok(3, 'A'),
        tok(4, 'A'),
        { startMs: 20_000, endMs: 22_000, speaker: 'Z' }, // Z is usable (> 1.5 s) but heard outside every segment
      ],
    });
    expect(plan.clusters.map((c) => [c.label, c.reuse])).toEqual([['A', 'spk-1']]);
    expect(plan.merges).toEqual([{ from: 'spk-2', label: 'A' }]);
  });
});

