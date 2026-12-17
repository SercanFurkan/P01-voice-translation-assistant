import { describe, expect, it, vi } from 'vitest';
import type { TranscriptSegment } from '@p01/shared';
import { Session } from '../src/session/session';
import { PENDING_BACKFILL_WINDOW_MS } from '../src/session/pending-speaker-backfill';
import { CapturingSink, openHarness, tick, type Harness } from './helpers/fakes';
import { BACKENDS, openBackend } from './helpers/store-backends';
import { SAMPLE_ID, sampleView } from './helpers/sample';

const diarized = () => openHarness({ config: { diarization: true } });
const finalsOf = (h: Harness) => h.sink.ofType('transcript.final').map((m) => m.segment);
/** Indexes (in sink.messages) of the transcript.final messages that a v2 socket would drop. */
const v3OnlyFinals = (sink: CapturingSink) =>
  sink.messages.flatMap((m, i) => (m.type === 'transcript.final' && sink.v3Only.has(i) ? [m.segment.id] : []));

/**
 * The first real test (2026-12-17): a new speaker's first line is short ("Uh, Joy ...'s a ...", 1440 ms), so its label
 * had not reached MIN_SPEAKER_AUDIO_MS and the line kept speakerId = null for good. Same shape, made-up text.
 */
function realShape(h: Harness): void {
  h.stt.current.final('Anyone else?', 'en', 9360, 9840, '1'); // label 1 is known by now (see below)
  h.stt.current.final('Uh, someone is a caretaker.', 'en', 10200, 11640, '2'); // 1440 ms: below the threshold
  h.stt.current.final('She is dealing with something.', 'en', 11760, 13260, '2'); // +1500 ms: allocates
}

describe('backfill of finals whose label was still pending (ARCHITECTURE §17.5)', () => {
  it('the real-test shape: the first line of the new speaker gets the speaker as soon as it is allocated', async () => {
    const h = await diarized();
    h.stt.current.final('Opening words that last long enough.', 'en', 0, 2000, '1');
    realShape(h);
    expect(h.session.segments.map((s) => s.speakerId)).toEqual(['spk-1', 'spk-1', 'spk-2', 'spk-2']);
    expect(finalsOf(h).map((s) => [s.id, s.speakerId ?? null])).toEqual([
      ['seg-000001', 'spk-1'],
      ['seg-000002', 'spk-1'],
      ['seg-000003', null],
      ['seg-000003', 'spk-2'], // re-sent, same id
      ['seg-000004', 'spk-2'],
    ]);
    // Only the re-sent one is v3-only: the original finals reach v2 sockets as before.
    expect(v3OnlyFinals(h.sink)).toEqual(['seg-000003']);
    h.session.dispose();
  });

  it('ordering: speakers.update, then the re-sent earlier finals (oldest first), then the allocating final', async () => {
    const h = await diarized();
    h.stt.current.final('Bir.', 'tr', 0, 500, '4');
    h.stt.current.final('Iki.', 'tr', 600, 1100, '4');
    h.sink.clear();
    h.stt.current.final('Uc.', 'tr', 1200, 1800, '4');
    expect(h.sink.messages.map((m) => (m.type === 'transcript.final' ? `final:${m.segment.id}` : m.type))).toEqual([
      'speakers.update', 'final:seg-000001', 'final:seg-000002', 'final:seg-000003',
    ]);
    const update = h.sink.ofType('speakers.update')[0]!;
    expect(update.speakers.map((s) => s.id)).toEqual(['spk-1']);
    h.session.dispose();
  });

  it('a label that never reaches 1500 ms stays without a speaker; other labels never touch its finals', async () => {
    const h = await diarized();
    h.stt.current.final('Toplanti baslasin.', 'tr', 0, 3000, '1');
    h.stt.current.final('Evet.', 'tr', 3000, 3250, '9');
    h.stt.current.final('Devam ediyoruz, herkes burada.', 'tr', 3300, 6000, '1');
    h.stt.current.final('Yeni biri konusuyor uzun uzun.', 'tr', 6100, 8000, '3');
    expect(h.session.segments.map((s) => s.speakerId)).toEqual(['spk-1', undefined, 'spk-1', 'spk-2']);
    expect(v3OnlyFinals(h.sink)).toEqual([]);
    h.session.dispose();
  });

  it('stream-scoped: a pending label of the old stream is not backfilled by the same raw label in a new stream', async () => {
    const h = await openHarness({ config: { diarization: true }, supervisor: { backoffMs: [5], steadyMs: 5 } });
    h.stt.current.final('Kisa.', 'tr', 0, 400, '1');
    h.stt.current.drop();
    await tick(40);
    expect(h.stt.streams).toHaveLength(2);
    h.stt.current.final('Yeni akista uzun bir cumle.', 'tr', 500, 2500, '1');
    expect(h.session.segments.map((s) => s.speakerId)).toEqual([undefined, 'spk-1']);
    h.session.dispose();
  });

  it('time cap: a pending final older than the window is not backfilled', async () => {
    const h = await diarized();
    h.stt.current.final('Kisa.', 'tr', 0, 400, '2');
    const later = 400 + PENDING_BACKFILL_WINDOW_MS + 1000;
    h.stt.current.final('Cok sonra uzun bir cumle.', 'tr', later, later + 2000, '2');
    expect(h.session.segments.map((s) => s.speakerId)).toEqual([undefined, 'spk-1']);
    h.session.dispose();
  });

  it('persists the backfilled id (reload) and keeps a translation that finished before the backfill', async () => {
    const h = await diarized();
    h.stt.current.final('Merhaba.', 'tr', 0, 800, '2');
    await vi.waitFor(() => expect(h.translator.calls).toHaveLength(1));
    h.translator.calls[0]!.succeed('Hello.');
    await vi.waitFor(() => expect(h.session.segments[0]!.translation).toMatchObject({ status: 'done', text: 'Hello.' }));
    h.stt.current.final('Bugun planimizi konusalim.', 'tr', 900, 2500, '2');
    await h.store.flush(h.session.id);
    const loaded = await h.store.load(h.session.id);
    expect(loaded!.segments.map((s) => s.speakerId)).toEqual(['spk-1', 'spk-1']);
    expect(loaded!.segments[0]!.translation).toMatchObject({ status: 'done', text: 'Hello.' });
    // The re-sent final carries the finished translation, so a client cannot fall back to "pending".
    const resent = finalsOf(h).filter((s) => s.id === 'seg-000001').at(-1)!;
    expect(resent).toMatchObject({ speakerId: 'spk-1', translation: { status: 'done', text: 'Hello.' } });
    h.session.dispose();
  });

  it('resume: the snapshot shows the backfilled id and every referenced speaker', async () => {
    const h = await diarized();
    h.stt.current.final('Kisa.', 'tr', 0, 600, '5');
    h.stt.current.final('Devam eden uzun cumle.', 'tr', 700, 2000, '5');
    const sink2 = new CapturingSink();
    h.session.attach(sink2);
    const snap = sink2.ofType('session.snapshot')[0]!;
    expect(snap.segments.map((s) => s.speakerId)).toEqual(['spk-1', 'spk-1']);
    expect(snap.speakers!.map((s) => s.id)).toEqual(['spk-1']);
    h.session.dispose();
  });

  it('diarization off: nothing is remembered or re-sent', async () => {
    const h = await openHarness();
    h.stt.current.final('Kisa.', 'tr', 0, 600, '5');
    h.stt.current.final('Devam eden uzun cumle.', 'tr', 700, 2000, '5');
    expect(finalsOf(h)).toHaveLength(2);
    expect(h.session.segments.every((s) => s.speakerId === undefined)).toBe(true);
    h.session.dispose();
  });
});

describe('segmentAttributed: the one hook for "segment X now has speaker Y"', () => {
  it('runs once per segment, after it was sent, for new finals and for backfilled ones', async () => {
    const calls: Array<[string, string | undefined, string]> = [];
    const spy = vi
      .spyOn(Session.prototype as unknown as { segmentAttributed(s: TranscriptSegment, how: string): void }, 'segmentAttributed')
      .mockImplementation(function (this: Session, segment, how) {
        // Already sent with the id when the hook runs.
        const sent = (this as unknown as { sink: CapturingSink }).sink.ofType('transcript.final').filter((m) => m.segment.id === segment.id).at(-1);
        expect(sent?.segment.speakerId).toBe(segment.speakerId);
        calls.push([segment.id, segment.speakerId, how]);
      });
    try {
      const h = await diarized();
      h.stt.current.final('Hi, I am someone.', 'en', 0, 900, '1'); // pending
      h.stt.current.final('Nice to meet you all.', 'en', 1000, 2200, '1'); // allocates
      h.stt.current.final('Short.', 'en', 2300, 2400, '7'); // stray, never qualifies
      h.stt.current.final('Next point.', 'en', 2500, 3000, '1'); // known speaker
      expect(calls).toEqual([
        ['seg-000001', 'spk-1', 'backfill'],
        ['seg-000002', 'spk-1', 'final'],
        ['seg-000004', 'spk-1', 'final'],
      ]);
      h.session.dispose();
    } finally {
      spy.mockRestore();
    }
  });
});

describe.each(BACKENDS)('a backfilled segment written again (%s store)', (backend) => {
  it('upserts speakerId and keeps the translation that was stored in between', async () => {
    const h = openBackend(backend);
    const view = sampleView({ state: 'active', segments: [] });
    await h.store.init(view);
    const base: TranscriptSegment = {
      id: 'seg-000001', index: 0, text: 'Merhaba.', language: 'tr', startMs: 0, endMs: 800, source: 'tab',
      translation: { status: 'pending', language: 'en', text: null }, finalizedAt: '2026-12-17T12:52:22.782Z',
    };
    await h.store.appendSegment(SAMPLE_ID, base);
    await h.store.appendTranslation(SAMPLE_ID, base.id, { status: 'done', language: 'en', text: 'Hello.' });
    await h.store.appendSegment(SAMPLE_ID, { ...base, translation: { status: 'done', language: 'en', text: 'Hello.' }, speakerId: 'spk-1' });
    const loaded = await h.reopen().load(SAMPLE_ID);
    expect(loaded!.segments).toHaveLength(1);
    expect(loaded!.segments[0]).toMatchObject({ speakerId: 'spk-1', translation: { status: 'done', text: 'Hello.' } });
  });
});
