import { describe, expect, it } from 'vitest';
import type { MeetingNotes, NoteMoment, ServerMessageV3 } from '@p01/shared';
import { toV2 } from '../src/ws/v2-projection';
import { BACKENDS, openBackend } from './helpers/store-backends';
import { READY_INFO, SAMPLE_ID, SAMPLE_LIVE, SAMPLE_NOTES_EN, SAMPLE_NOTES_TR, sampleView } from './helpers/sample';

const MOMENTS: NoteMoment[] = [
  { text: 'Sürüm 2 cuma günü çıkıyor', kind: 'decision', atMs: 61_000, sourceSegmentIds: ['seg-000003'] },
  { text: 'Kılavuz güncellensin', kind: 'bookmark', atMs: 3_725_000, sourceSegmentIds: ['seg-000004', 'seg-000005'] },
];

describe.each(BACKENDS)('moments in stored notes (%s)', (backend) => {
  it('final and live notes keep their moments exactly (times, kinds, sources)', async () => {
    const store = openBackend(backend).store;
    await store.init(sampleView({ state: 'active', endedAt: null, notes: structuredClone(READY_INFO) }));
    const final: MeetingNotes[] = [{ ...SAMPLE_NOTES_TR, moments: MOMENTS }, { ...SAMPLE_NOTES_EN, moments: MOMENTS.map((m) => ({ ...m, text: `[en] ${m.text}` })) }];
    await store.writeNotes(SAMPLE_ID, { live: { ...SAMPLE_LIVE, moments: [MOMENTS[0]!] }, final }, '# md');
    const loaded = await store.load(SAMPLE_ID);
    expect(loaded!.finalNotes[0]!.moments).toEqual(MOMENTS);
    expect(loaded!.finalNotes[1]!.moments![1]).toEqual({ ...MOMENTS[1]!, text: `[en] ${MOMENTS[1]!.text}` });
    expect(loaded!.liveNotes!.moments).toEqual([MOMENTS[0]]);
  });

  it('notes stored before moments existed load without the field (legacy)', async () => {
    const store = openBackend(backend).store;
    await store.init(sampleView({ state: 'active', endedAt: null, notes: structuredClone(READY_INFO) }));
    await store.writeNotes(SAMPLE_ID, { live: null, final: [SAMPLE_NOTES_TR, SAMPLE_NOTES_EN] }, '# md');
    const loaded = await store.load(SAMPLE_ID);
    for (const n of loaded!.finalNotes) expect('moments' in n).toBe(false);
  });
});

describe('moments and protocol v2', () => {
  const withMoments = { ...SAMPLE_NOTES_TR, moments: MOMENTS };

  it('notes.ready and notes.live lose the moments for a v2 client and are otherwise the same notes', () => {
    for (const type of ['notes.ready', 'notes.live'] as const) {
      const v3: ServerMessageV3 = { type, sessionId: SAMPLE_ID, notes: withMoments };
      const v2 = toV2(v3) as { notes: MeetingNotes };
      expect(v2.notes).not.toHaveProperty('moments');
      const baseline = toV2({ type, sessionId: SAMPLE_ID, notes: SAMPLE_NOTES_TR } as ServerMessageV3) as { notes: MeetingNotes };
      expect(v2.notes).toEqual(baseline.notes);
    }
  });

  it('a v3 message is not modified by the projection', () => {
    const v3: ServerMessageV3 = { type: 'notes.ready', sessionId: SAMPLE_ID, notes: withMoments };
    toV2(v3);
    expect(v3.notes.moments).toEqual(MOMENTS);
  });
});
