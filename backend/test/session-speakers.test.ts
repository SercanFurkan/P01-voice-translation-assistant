import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MeetingNotes, ServerMessageV3, Translator } from '@p01/shared';
import { createLogger } from '../src/log';
import { CapturingSink, FakeStt, type FakeSttStream, openHarness, tick, err, type Harness } from './helpers/fakes';
import { fakeNotes } from './helpers/fake-services';
import { MIN_SPEAKER_AUDIO_MS } from '../src/speakers/registry';

/** Translates at once, so ending a session never waits for the drain timeout. */
const instantTranslator: Translator = {
  model: 'instant',
  async translate(req) {
    return { segmentId: req.segmentId, text: `[${req.targetLanguage}] ${req.text}`, targetLanguage: req.targetLanguage, model: 'instant', latencyMs: 1 };
  },
};
const diarized = (over: Parameters<typeof openHarness>[0] = {}) => openHarness({ config: { diarization: true }, ...over });

/** Records store writes and outgoing messages in one timeline. */
function trace(h: Harness): string[] {
  const order: string[] = [];
  const store = h.store as unknown as Record<string, (...a: unknown[]) => unknown>;
  for (const name of ['writeSpeakers', 'appendSegment', 'writeTranscripts', 'writeNotes', 'writeRecord']) {
    const orig = store[name]!.bind(h.store);
    vi.spyOn(store, name).mockImplementation((...a: unknown[]) => {
      order.push(`store:${name}`);
      return orig(...a);
    });
  }
  const send = h.sink.send.bind(h.sink);
  vi.spyOn(h.sink, 'send').mockImplementation((m: ServerMessageV3) => {
    order.push(`send:${m.type}`);
    return send(m);
  });
  return order;
}

const speakersOf = (sink: CapturingSink) => sink.ofType('speakers.update').at(-1)?.speakers ?? [];
const finalsOf = (h: Harness) => h.sink.ofType('transcript.final').map((m) => m.segment);

describe('config.diarization', () => {
  it('follows the server default (DIARIZATION) and a per-session override', async () => {
    const off = await openHarness();
    expect(off.session.config.diarization).toBe(false);
    const envOn = await openHarness({ env: { DIARIZATION: 'true' } });
    expect(envOn.session.config.diarization).toBe(true);
    const override = await openHarness({ env: { DIARIZATION: 'true' }, config: { diarization: false } });
    expect(override.session.config.diarization).toBe(false);
    const on = await diarized();
    expect(on.session.config.diarization).toBe(true);
    for (const h of [off, envOn, override, on]) h.session.dispose();
  });

  it('asks the provider for speaker labels only when on (the option key is absent otherwise)', async () => {
    const on = await diarized();
    expect(on.stt.openOptions[0]).toMatchObject({ diarization: true });
    const off = await openHarness();
    expect('diarization' in off.stt.openOptions[0]!).toBe(false);
    on.session.dispose();
    off.session.dispose();
  });

  it('session.started carries the effective flag', async () => {
    const sink = new CapturingSink();
    const h = await diarized();
    h.session.attach(sink);
    expect(sink.ofType('session.snapshot')[0]!.config.diarization).toBe(true);
    h.session.dispose();
  });

  it('with diarization off, provider labels are ignored: no speakers, no speakerId, no update', async () => {
    const h = await openHarness();
    h.stt.current.partial('Merhaba', 'tr', 0, '1');
    h.stt.current.final('Merhaba.', 'tr', 0, 1500, '1');
    expect(h.sink.ofType('speakers.update')).toHaveLength(0);
    expect(h.sink.ofType('transcript.partial')[0]).not.toHaveProperty('speakerId');
    expect(finalsOf(h)[0]).not.toHaveProperty('speakerId');
    expect(h.session.speakers.list()).toEqual([]);
    h.session.dispose();
  });
});

describe('finals and the ordering rule', () => {
  it('creates the speaker, persists speakers.json, announces it and only then appends and sends the final', async () => {
    const h = await diarized();
    const order = trace(h);
    h.stt.current.final('Merhaba.', 'tr', 0, 1500, '1');
    expect(order).toEqual(['store:writeSpeakers', 'send:speakers.update', 'send:transcript.final', 'store:appendSegment']);
    expect(speakersOf(h.sink)).toEqual([{ id: 'spk-1', ordinal: 1, label: 'Speaker 1', displayName: null, origin: 'diarization', mergedInto: null }]);
    expect(finalsOf(h)[0]).toMatchObject({ speakerId: 'spk-1' });
    h.session.dispose();
  });

  it('a known speaker sends no new update; a second one is announced before its first final', async () => {
    const h = await diarized();
    h.stt.current.final('Bir.', 'tr', 0, 1500, '1');
    h.stt.current.final('Iki.', 'tr', 500, 2000, '1');
    h.stt.current.final('Uc.', 'tr', 900, 2400, '2');
    h.stt.current.final('Dort.', 'tr', 1200, 2700, '1');
    const types = h.sink.types.filter((t) => t === 'speakers.update' || t === 'transcript.final');
    expect(types).toEqual([
      'speakers.update', 'transcript.final', 'transcript.final', 'speakers.update', 'transcript.final', 'transcript.final',
    ]);
    expect(finalsOf(h).map((s) => s.speakerId)).toEqual(['spk-1', 'spk-1', 'spk-2', 'spk-1']);
    expect(speakersOf(h.sink).map((s) => s.id)).toEqual(['spk-1', 'spk-2']);
    h.session.dispose();
  });

  it('every speakers.update strictly precedes the first message that references its speaker (finals and partials)', async () => {
    const h = await diarized();
    h.stt.current.final('Bir.', 'tr', 0, 1500, '1');
    h.stt.current.partial('Iki', 'tr', 500, '2'); // unknown label: never creates, no id
    h.stt.current.final('Iki devam.', 'tr', 500, 2000, '2');
    h.stt.current.partial('Uc', 'tr', 900, '2'); // now known
    const known = new Set<string>();
    for (const m of h.sink.messages) {
      if (m.type === 'speakers.update') m.speakers.forEach((s) => known.add(s.id));
      if (m.type === 'transcript.final' && m.segment.speakerId) expect(known.has(m.segment.speakerId)).toBe(true);
      if (m.type === 'transcript.partial' && m.speakerId) expect(known.has(m.speakerId)).toBe(true);
    }
    h.session.dispose();
  });

  it('a final without a label has no speaker; an empty final creates nothing', async () => {
    const h = await diarized();
    h.stt.current.final('Etiketsiz.', 'tr', 0, 500);
    h.stt.current.final('   ', 'tr', 500, 2000, '3');
    expect(finalsOf(h)[0]).not.toHaveProperty('speakerId');
    expect(h.session.speakers.list()).toEqual([]);
    h.session.dispose();
  });

  it('stores speakerId in segments.jsonl and the segment kept in memory', async () => {
    const h = await diarized();
    h.stt.current.final('Merhaba.', 'tr', 0, 1500, '4');
    await h.store.flush(h.session.id);
    const line = JSON.parse(readFileSync(join(h.store.sessionDir(h.session.id), 'segments.jsonl'), 'utf8').split('\n')[0]!);
    expect(line).toMatchObject({ kind: 'segment', id: 'seg-000001', speakerId: 'spk-1' });
    expect(h.session.segments[0]!.speakerId).toBe('spk-1');
    h.session.dispose();
  });
});

describe('MIN_SPEAKER_AUDIO_MS: a new label needs 1500 ms of final audio before it is a speaker', () => {
  it('a short "Evet." with a stray label creates no speaker and no update', async () => {
    const h = await diarized();
    h.stt.current.final('Toplanti baslasin.', 'tr', 0, 3000, '1');
    h.stt.current.final('Evet.', 'tr', 3000, 3250, '9');
    expect(h.session.speakers.list().map((s) => s.id)).toEqual(['spk-1']);
    expect(h.sink.ofType('speakers.update')).toHaveLength(1);
    expect(finalsOf(h).map((s) => s.speakerId)).toEqual(['spk-1', undefined]);
    h.session.dispose();
  });

  it('a label that keeps talking is allocated at the crossing final; earlier finals are backfilled first', async () => {
    const h = await diarized();
    const order = trace(h);
    h.stt.current.final('Bir.', 'tr', 0, 700, '2');
    h.stt.current.final('Iki.', 'tr', 700, 1400, '2');
    expect(h.session.speakers.list()).toEqual([]);
    expect(MIN_SPEAKER_AUDIO_MS).toBe(1500);
    order.length = 0;
    h.stt.current.final('Uc.', 'tr', 1400, 2100, '2'); // 700 + 700 + 700 = 2100 >= 1500
    // speakers.update -> the two earlier finals again (backfilled) -> the allocating final (§17.3).
    expect(order).toEqual([
      'store:writeSpeakers', 'send:speakers.update',
      'send:transcript.final', 'store:appendSegment',
      'send:transcript.final', 'store:appendSegment',
      'send:transcript.final', 'store:appendSegment',
    ]);
    h.stt.current.final('Dort.', 'tr', 2100, 2300, '2');
    expect(finalsOf(h).map((s) => [s.id, s.speakerId])).toEqual([
      ['seg-000001', undefined], ['seg-000002', undefined],
      ['seg-000001', 'spk-1'], ['seg-000002', 'spk-1'],
      ['seg-000003', 'spk-1'], ['seg-000004', 'spk-1'],
    ]);
    expect(h.session.segments.map((s) => s.speakerId)).toEqual(['spk-1', 'spk-1', 'spk-1', 'spk-1']);
    h.session.dispose();
  });

  it('partials of a still-pending label carry no id', async () => {
    const h = await diarized();
    h.stt.current.final('Kisa.', 'tr', 0, 300, '5');
    h.stt.current.partial('Devam', 'tr', 300, '5');
    expect(h.sink.ofType('transcript.partial').at(-1)).not.toHaveProperty('speakerId');
    h.session.dispose();
  });
});

describe('partials (unstable labels)', () => {
  it('carry a speakerId only for labels already bound in this stream; they never create a speaker', async () => {
    const h = await diarized();
    h.stt.current.partial('Merhaba', 'tr', 0, '1');
    expect(h.sink.ofType('transcript.partial')[0]).not.toHaveProperty('speakerId');
    expect(h.session.speakers.list()).toEqual([]);
    expect(h.sink.ofType('speakers.update')).toHaveLength(0);

    h.stt.current.final('Merhaba.', 'tr', 0, 1500, '1');
    h.stt.current.partial('Nasilsin', 'tr', 800, '1');
    expect(h.sink.ofType('transcript.partial').at(-1)).toMatchObject({ speakerId: 'spk-1' });
    expect(h.session.partial).toMatchObject({ speakerId: 'spk-1' });
    h.session.dispose();
  });

  it('the id may change between revisions (flip), and flipping to an unseen label creates nothing', async () => {
    const h = await diarized();
    h.stt.current.final('A.', 'tr', 0, 1500, '1');
    h.stt.current.final('B.', 'tr', 500, 2000, '2');
    h.stt.current.partial('c', 'tr', 900, '2');
    h.stt.current.partial('cd', 'tr', 900, '1');
    h.stt.current.partial('cde', 'tr', 900, '7');
    h.stt.current.final('cde.', 'tr', 900, 2400, '1');
    const partials = h.sink.ofType('transcript.partial');
    expect(partials.map((p) => p.speakerId)).toEqual(['spk-2', 'spk-1', undefined]);
    expect(h.session.speakers.list().map((s) => s.id)).toEqual(['spk-1', 'spk-2']); // no phantom speaker for "7"
    h.session.dispose();
  });

  it('a partial without a label, or with diarization off, has no id', async () => {
    const h = await diarized();
    h.stt.current.final('A.', 'tr', 0, 1500, '1');
    h.stt.current.partial('x', 'tr', 500);
    expect(h.sink.ofType('transcript.partial').at(-1)).not.toHaveProperty('speakerId');
    h.session.dispose();
  });
});

describe('stream index: new streams give new speakers (Soniox restarts its numbering)', () => {
  it('after an STT drop and reconnect the same raw label is a new speaker', async () => {
    const h = await diarized({ supervisor: { backoffMs: [5], steadyMs: 5 } });
    h.stt.current.final('Bir.', 'tr', 0, 1500, '1');
    h.stt.current.drop();
    await tick(40);
    expect(h.stt.streams).toHaveLength(2);
    h.stt.current.final('Iki.', 'tr', 600, 2100, '1');
    expect(finalsOf(h).map((s) => s.speakerId)).toEqual(['spk-1', 'spk-2']);
    expect(speakersOf(h.sink).map((s) => s.id)).toEqual(['spk-1', 'spk-2']);
    // the partial of the new stream does not resolve to the old stream's speaker before its own final
    h.stt.current.partial('Uc', 'tr', 900, '2');
    expect(h.sink.ofType('transcript.partial').at(-1)).not.toHaveProperty('speakerId');
    h.session.dispose();
  });

  it('after detach and resume the new stream gets new speakers', async () => {
    const h = await diarized();
    h.stt.current.final('Bir.', 'tr', 0, 1500, '1');
    h.session.detach(h.sink);
    await tick(5);
    const sink2 = new CapturingSink();
    h.session.attach(sink2);
    await tick(5);
    expect(h.stt.streams).toHaveLength(2);
    h.stt.current.final('Iki.', 'tr', 600, 2100, '1');
    expect(sink2.ofType('transcript.final')[0]!.segment.speakerId).toBe('spk-2');
    h.session.dispose();
  });

  it('after the planned rotation (rotateAfterMs elapsed on fake timers) the new stream gets new speakers', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const h = await diarized({ supervisor: { rotateAfterMs: 10_000 } });
      h.stt.current.final('Bir.', 'tr', 0, 1500, '1');
      expect(h.stt.streams).toHaveLength(1);
      // The rotation timer fires only when the fake clock is advanced: no wall-clock race with the test body.
      await vi.advanceTimersByTimeAsync(10_000);
      await vi.waitFor(() => expect(h.stt.streams.length).toBeGreaterThanOrEqual(2));
      h.stt.current.final('Iki.', 'tr', 600, 2100, '1');
      const ids = finalsOf(h).map((s) => s.speakerId);
      expect(ids[0]).toBe('spk-1');
      expect(ids[1]).toBeDefined();
      expect(ids[1]).not.toBe('spk-1');
      h.session.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a late final of the old stream (draining on detach) still maps through the old stream', async () => {
    const h = await diarized();
    h.stt.current.final('Bir.', 'tr', 0, 1500, '1');
    h.stt.current.onEndEmit = () => h.stt.streams[0]!.final('Rest.', 'tr', 500, 2000, '1');
    h.session.detach(h.sink);
    await tick(5);
    expect(h.session.segments.map((s) => s.speakerId)).toEqual(['spk-1', 'spk-1']);
    h.session.dispose();
  });
});

describe('snapshot', () => {
  it('carries every speaker (merged ones too) and the partial speakerId; ids in segments are all listed', async () => {
    const h = await diarized();
    h.stt.current.final('A.', 'tr', 0, 1500, '1');
    h.stt.current.final('B.', 'tr', 500, 2000, '2');
    await h.session.mergeSpeakers(['spk-2'], 'spk-1');
    h.stt.current.partial('c', 'tr', 900, '2');
    const sink2 = new CapturingSink();
    h.session.attach(sink2);
    const snap = sink2.ofType('session.snapshot')[0]!;
    expect(snap.speakers!.map((s) => [s.id, s.mergedInto])).toEqual([['spk-1', null], ['spk-2', 'spk-1']]);
    expect(snap.partial).toMatchObject({ speakerId: 'spk-2' });
    const listed = new Set(snap.speakers!.map((s) => s.id));
    for (const seg of snap.segments) expect(listed.has(seg.speakerId!)).toBe(true);
    h.session.dispose();
  });

  it('a session without speakers has an empty list', async () => {
    const h = await openHarness();
    const sink2 = new CapturingSink();
    h.session.attach(sink2);
    expect(sink2.ofType('session.snapshot')[0]!.speakers).toEqual([]);
    h.session.dispose();
  });
});

describe('STT_BAD_REQUEST fallback', () => {
  it('the first open retries once without diarization and the session runs with diarization false', async () => {
    const stt = new FakeStt();
    const warn = vi.fn();
    const log = { ...createLogger({ sink: () => {} }), warn, child: () => log };
    stt.openError = err('STT_BAD_REQUEST', false);
    let calls = 0;
    const open = stt.openStream.bind(stt);
    vi.spyOn(stt, 'openStream').mockImplementation(async (options, handlers) => {
      if (++calls > 1) stt.openError = null; // only the first open is rejected
      return open(options, handlers);
    });
    const h = await diarized({ stt, log });
    expect(stt.openOptions).toHaveLength(2);
    expect(stt.openOptions[0]).toMatchObject({ diarization: true });
    expect('diarization' in stt.openOptions[1]!).toBe(false);
    expect(h.session.config.diarization).toBe(false);
    expect(warn).toHaveBeenCalled();
    // labels are ignored from now on
    stt.current.final('Merhaba.', 'tr', 0, 1500, '1');
    expect(h.session.segments[0]).not.toHaveProperty('speakerId');
    h.session.dispose();
  });

  it('is announced in session.started (visible to the client)', async () => {
    const stt = new FakeStt();
    stt.openError = err('STT_BAD_REQUEST', false);
    let calls = 0;
    const open = stt.openStream.bind(stt);
    vi.spyOn(stt, 'openStream').mockImplementation(async (options, handlers) => {
      calls++;
      if (calls > 1) stt.openError = null;
      return open(options, handlers);
    });
    const sink = new CapturingSink();
    const { Session } = await import('../src/session/session');
    const base = await openHarness({ stt: new FakeStt() });
    const session = new Session({ sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['mic'], diarization: true }, sink, {
      ...base.deps,
      services: { ...base.services, stt },
    });
    await session.open();
    expect(sink.ofType('session.started')[0]!.config.diarization).toBe(false);
    expect(sink.ofType('error')).toHaveLength(0);
    session.dispose();
    base.session.dispose();
  });

  it('only for STT_BAD_REQUEST and only while diarization is on', async () => {
    const stt1 = new FakeStt();
    stt1.openError = err('STT_AUTH_FAILED', false);
    await expect(diarized({ stt: stt1 })).rejects.toMatchObject({ code: 'STT_AUTH_FAILED' });
    expect(stt1.openOptions).toHaveLength(1);

    const stt2 = new FakeStt();
    stt2.openError = err('STT_BAD_REQUEST', false);
    await expect(openHarness({ stt: stt2 })).rejects.toMatchObject({ code: 'STT_BAD_REQUEST' });
    expect(stt2.openOptions).toHaveLength(1);
  });

  it('if the retry fails too, the error is reported', async () => {
    const stt = new FakeStt();
    stt.openError = err('STT_BAD_REQUEST', false);
    await expect(diarized({ stt })).rejects.toMatchObject({ code: 'STT_BAD_REQUEST' });
    expect(stt.openOptions).toHaveLength(2);
  });
});

describe('STT_BAD_REQUEST after the stream was accepted (first stream, no final yet)', () => {
  /** Accepts the connection, then closes it 300 ms later when it asked for diarization. */
  class LateRejectStt extends FakeStt {
    override async openStream(options: Parameters<FakeStt['openStream']>[0], handlers: Parameters<FakeStt['openStream']>[1]) {
      const stream = await super.openStream(options, handlers);
      if (options.diarization) {
        setTimeout(() => (stream as unknown as FakeSttStream).close({ reason: 'error', error: { code: 'STT_BAD_REQUEST', message: 'bad request', retryable: false } }), 300);
      }
      return stream;
    }
  }
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('reopens once without diarization and sets config.diarization false, without telling the client', async () => {
    const stt = new LateRejectStt();
    const h = await diarized({ stt });
    expect(h.session.config.diarization).toBe(true);
    h.session.writeAudio(Buffer.alloc(3200));
    await wait(500);
    expect(stt.openOptions).toHaveLength(2);
    expect(stt.openOptions[0]).toMatchObject({ diarization: true });
    expect('diarization' in stt.openOptions[1]!).toBe(false);
    expect(h.session.config.diarization).toBe(false);
    expect(h.sink.ofType('error')).toHaveLength(0); // nothing reaches the client, as on the early path
    // the session keeps working: finals on the new stream carry no speaker even with a label
    stt.current.final('Merhaba.', 'tr', 0, 2000, '1');
    expect(finalsOf(h)[0]).not.toHaveProperty('speakerId');
    expect(h.session.speakers.list()).toEqual([]);
    // only once: a second rejection of the new stream is not retried with other options
    stt.current.close({ reason: 'error', error: { code: 'STT_BAD_REQUEST', message: 'again', retryable: false } });
    await wait(100);
    expect(stt.openOptions).toHaveLength(2);
    expect(h.sink.ofType('error').filter((m) => m.error.code === 'STT_BAD_REQUEST')).toHaveLength(1); // the give-up warning
    h.session.dispose();
  });

  it('does nothing special after a final was received', async () => {
    const stt = new LateRejectStt();
    const h = await diarized({ stt });
    stt.current.final('Merhaba.', 'tr', 0, 2000, '1');
    await wait(500);
    expect(stt.openOptions).toHaveLength(1);
    expect(h.session.config.diarization).toBe(true);
    h.session.dispose();
  });
});

describe('renameSpeaker / mergeSpeakers side effects', () => {
  async function meeting() {
    const h = await diarized();
    h.stt.current.final('Merhaba.', 'tr', 0, 1500, '1');
    h.stt.current.final('Selam.', 'tr', 800, 2300, '2');
    await tick();
    h.translator.calls.forEach((c) => c.succeed());
    await tick();
    return h;
  }

  it('live session: persist, then push (no transcript re-render while the meeting runs)', async () => {
    const h = await meeting();
    h.sink.clear();
    const order = trace(h);
    const result = await h.session.renameSpeaker('spk-1', '  Ayşe ');
    expect(result).toMatchObject({ ok: true, changed: true, notesStale: false });
    expect(order).toEqual(['store:writeSpeakers', 'send:speakers.update']);
    expect(speakersOf(h.sink)[0]).toMatchObject({ id: 'spk-1', displayName: 'Ayşe', origin: 'manual' });
    const onDisk = JSON.parse(readFileSync(join(h.store.sessionDir(h.session.id), 'speakers.json'), 'utf8'));
    expect(onDisk.speakers[0]).toMatchObject({ displayName: 'Ayşe' });
    expect(onDisk.revision).toBe(h.session.speakers.revision);
    h.session.dispose();
  });

  it('an unchanged rename answers ok without a write or push', async () => {
    const h = await meeting();
    await h.session.renameSpeaker('spk-1', 'Ayşe');
    h.sink.clear();
    const order = trace(h);
    expect(await h.session.renameSpeaker('spk-1', 'Ayşe')).toMatchObject({ ok: true, changed: false });
    expect(order).toEqual([]);
    h.session.dispose();
  });

  it('ended session: persist, push, then transcripts are re-rendered and written (awaited) before the answer', async () => {
    const h = await meeting();
    await h.session.end('user');
    await h.session.settled();
    h.sink.clear();
    const order = trace(h);
    let answered = false;
    const pending = h.session.mergeSpeakers(['spk-2'], 'spk-1').then((r) => {
      answered = true;
      return r;
    });
    await pending;
    expect(answered).toBe(true);
    expect(order.slice(0, 2)).toEqual(['store:writeSpeakers', 'send:speakers.update']);
    expect(order).toContain('store:writeTranscripts');
    expect(order).toContain('store:writeNotes'); // notes are ready (fake generator), so notes.md is re-rendered
    expect(order.indexOf('send:speakers.update')).toBeLessThan(order.indexOf('store:writeTranscripts'));
    h.session.dispose();
  });

  it('notesStale is true iff a final notes variant is ready', async () => {
    const h = await meeting();
    expect(await h.session.renameSpeaker('spk-1', 'A')).toMatchObject({ notesStale: false });
    await h.session.end('user');
    await h.session.settled();
    expect(h.session.notes.info().variants[0]!.status).toBe('ready');
    expect(await h.session.renameSpeaker('spk-1', 'B')).toMatchObject({ notesStale: true });
    h.session.dispose();
  });

  it('notesStale: a rename while the notes are being generated is stale, and stays stale once they are ready', async () => {
    const h = await meeting();
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const original = h.notes.impl;
    h.notes.impl = async (req, options) => {
      await gate;
      return original(req, options);
    };
    await h.session.end('user');
    for (let i = 0; i < 20 && h.notes.calls.length === 0; i++) await tick();
    expect(h.session.notes.info().variants[0]!.status).toBe('pending');
    expect(await h.session.renameSpeaker('spk-1', 'During')).toMatchObject({ notesStale: true });
    release();
    await h.session.settled();
    expect(h.session.notes.info().variants[0]!.status).toBe('ready');
    expect(await h.session.renameSpeaker('spk-1', 'During')).toMatchObject({ changed: false, notesStale: true });
    h.session.dispose();
  });

  it('notesStale: regenerating after the rename makes the notes current again; a no-op rename never makes them stale', async () => {
    const h = await meeting();
    await h.session.end('user');
    await h.session.settled();
    expect(await h.session.renameSpeaker('spk-1', 'Late')).toMatchObject({ notesStale: true });
    expect(h.session.regenerateNotes()).toBe('started');
    await h.session.settled();
    expect(await h.session.renameSpeaker('spk-1', 'Late')).toMatchObject({ changed: false, notesStale: false });
    expect(await h.session.renameSpeaker('spk-1', 'Later')).toMatchObject({ changed: true, notesStale: true });
    h.session.dispose();
  });

  it('notesStale is false when the notes failed', async () => {
    const h = await meeting();
    h.notes.impl = async () => {
      throw err('NOTES_FAILED', false);
    };
    await h.session.end('user');
    await h.session.settled();
    expect(await h.session.renameSpeaker('spk-1', 'B')).toMatchObject({ ok: true, notesStale: false });
    h.session.dispose();
  });

  it('a failed registry operation changes nothing: no write, no push', async () => {
    const h = await meeting();
    h.sink.clear();
    const order = trace(h);
    expect(await h.session.renameSpeaker('spk-9', 'X')).toMatchObject({ ok: false, code: 'not_found' });
    expect(await h.session.renameSpeaker('spk-1', '')).toMatchObject({ ok: false, code: 'invalid_name' });
    expect(await h.session.mergeSpeakers(['spk-1'], 'spk-1')).toMatchObject({ ok: false, code: 'self' });
    expect(order).toEqual([]);
    h.session.dispose();
  });

  it('a detached session (no client) still persists; the push is a no-op', async () => {
    const h = await meeting();
    h.session.detach(h.sink);
    await tick(5);
    const order = trace(h);
    expect(await h.session.renameSpeaker('spk-1', 'Ayşe')).toMatchObject({ ok: true, changed: true });
    expect(order).toEqual(['store:writeSpeakers']);
    h.session.dispose();
  });

  it('concurrent rename and autoName keep the manual name, whichever order they arrive in', async () => {
    for (const autoFirst of [true, false]) {
      const h = await meeting();
      const rename = () => h.session.renameSpeaker('spk-1', 'Manuel');
      const auto = () => h.session.autoNameSpeaker('spk-1', 'From Platform', 'platform');
      if (autoFirst) await Promise.all([Promise.resolve(auto()), rename()]);
      else await Promise.all([rename(), Promise.resolve(auto())]);
      await h.store.flush(h.session.id);
      expect(h.session.speakers.get('spk-1')).toMatchObject({ displayName: 'Manuel', origin: 'manual' });
      const onDisk = JSON.parse(readFileSync(join(h.store.sessionDir(h.session.id), 'speakers.json'), 'utf8'));
      expect(onDisk.speakers[0]).toMatchObject({ displayName: 'Manuel', origin: 'manual' });
      h.session.dispose();
    }
  });

  it('a later autoName never undoes an earlier manual rename that is still being written', async () => {
    const h = await meeting();
    const renaming = h.session.renameSpeaker('spk-1', 'Manuel');
    expect(h.session.autoNameSpeaker('spk-1', 'From Platform', 'platform')).toBe(false);
    await renaming;
    expect(speakersOf(h.sink).find((s) => s.id === 'spk-1')!.displayName).toBe('Manuel');
    h.session.dispose();
  });
});

describe('notes requests carry root speakers', () => {
  it('final notes: segments have root ids, `speakers` lists the active roots; renames and merges apply to a regeneration', async () => {
    const h = await diarized({ translator: instantTranslator });
    h.stt.current.final('A.', 'tr', 0, 1500, '1');
    h.stt.current.final('B.', 'tr', 500, 2000, '2');
    h.stt.current.final('C.', 'tr', 900, 2400, '3');
    await h.session.renameSpeaker('spk-1', 'Ayşe');
    await h.session.mergeSpeakers(['spk-2'], 'spk-1');
    await h.session.end('user');
    await h.session.settled();
    const req = h.notes.calls[0]!;
    expect(req.segments.map((s) => s.speakerId)).toEqual(['spk-1', 'spk-1', 'spk-3']);
    expect(req.speakers!.map((s) => [s.id, s.displayName])).toEqual([['spk-1', 'Ayşe'], ['spk-3', null]]);
    // stored segments keep the original ids
    expect(h.session.segments.map((s) => s.speakerId)).toEqual(['spk-1', 'spk-2', 'spk-3']);

    await h.session.renameSpeaker('spk-3', 'Mehmet');
    expect(h.session.regenerateNotes()).toBe('started');
    await h.session.settled();
    expect(h.notes.calls[1]!.speakers!.map((s) => s.displayName)).toEqual(['Ayşe', 'Mehmet']);
    h.session.dispose();
  });

  it('a session without speaker ids sends no `speakers` key and no speakerId (request as before)', async () => {
    const h = await openHarness({ translator: instantTranslator });
    h.stt.current.final('A.', 'tr', 0, 500);
    await h.session.end('user');
    await h.session.settled();
    const req = h.notes.calls[0]!;
    expect('speakers' in req).toBe(false);
    expect(req.segments.every((s) => !('speakerId' in s))).toBe(true);
    h.session.dispose();
  });

  it('a diarization session where no final got a label also sends nothing about speakers', async () => {
    const h = await diarized({ translator: instantTranslator });
    h.stt.current.final('A.', 'tr', 0, 500);
    await h.session.end('user');
    await h.session.settled();
    expect('speakers' in h.notes.calls[0]!).toBe(false);
    h.session.dispose();
  });

  it('live notes: segments and the ids inside `previous` are resolved to roots', async () => {
    const clock = { t: 0, handlers: [] as Array<() => void> };
    const h = await diarized({
      env: { LIVE_NOTES_INTERVAL_MS: '1000', LIVE_NOTES_MIN_NEW_SEGMENTS: '1' },
      liveNotesClock: {
        now: () => clock.t,
        setInterval: (fn: () => void) => (clock.handlers.push(fn), clock.handlers.length),
        clearInterval: () => {},
      },
    });
    h.stt.current.final('A.', 'tr', 0, 1500, '1');
    h.stt.current.final('B.', 'tr', 500, 2000, '2');
    await h.session.mergeSpeakers(['spk-2'], 'spk-1');
    const previous: MeetingNotes = fakeNotes({
      sessionId: h.session.id,
      language: 'tr',
      kind: 'live',
      keyPoints: [{ text: 'k', sourceSegmentIds: [], speakerIds: ['spk-2', 'spk-1', 'spk-99'] }],
      actionItems: [{ owner: null, task: 't', due: null, sourceSegmentIds: [], ownerSpeakerId: 'spk-2' }],
      coveredSegmentCount: 0,
    });
    h.session.notes.acceptLive(previous);
    // the stored draft keeps the original ids; only the request is resolved
    expect(h.session.notes.liveNotes()!.keyPoints[0]!.speakerIds).toEqual(['spk-2', 'spk-1', 'spk-99']);
    clock.t = 120_000;
    await h.session.liveScheduler!.tick();
    const req = h.liveNotes.calls[0]!;
    expect(req.segments.map((s) => s.speakerId)).toEqual(['spk-1', 'spk-1']);
    expect(req.speakers!.map((s) => s.id)).toEqual(['spk-1']);
    expect(req.previous!.keyPoints[0]!.speakerIds).toEqual(['spk-1']);
    expect(req.previous!.actionItems[0]!.ownerSpeakerId).toBe('spk-1');
    h.session.dispose();
  });
});

describe('logging', () => {
  it('speaker names never reach info/warn/error logs; ids and counts only', async () => {
    const lines: string[] = [];
    const log = createLogger({ level: 'debug', sink: (l) => lines.push(l) });
    const h = await diarized({ log, translator: instantTranslator });
    h.stt.current.final('Merhaba.', 'tr', 0, 1500, '1');
    h.stt.current.final('Selam.', 'tr', 500, 2000, '2');
    await h.session.renameSpeaker('spk-1', 'Gizli Isim');
    await h.session.mergeSpeakers(['spk-2'], 'spk-1');
    h.session.autoNameSpeaker('spk-1', 'Baska Isim', 'platform');
    await h.session.end('user');
    await h.session.settled();
    const parsed = lines.map((l) => JSON.parse(l) as { level: string; msg: string });
    expect(parsed.some((p) => p.msg === 'speaker renamed')).toBe(true);
    for (const p of parsed.filter((x) => x.level !== 'debug')) expect(JSON.stringify(p)).not.toMatch(/Gizli Isim|Baska Isim/);
    expect(lines.join('\n')).not.toMatch(/Gizli Isim|Baska Isim/); // not even at debug
    h.session.dispose();
  });
});

describe('write race: a rename during the end flow is never overwritten by a stale render', () => {
  it('transcript.md and transcript.txt on disk carry the name set while the end flow waited on the disk', async () => {
    const h = await diarized({ translator: instantTranslator });
    h.stt.current.final('Merhaba.', 'tr', 0, 1500, '1');
    await tick();
    let gateOpen!: () => void;
    const gate = new Promise<void>((resolve) => (gateOpen = resolve));
    const flush = h.store.flush.bind(h.store);
    let first = true;
    vi.spyOn(h.store, 'flush').mockImplementation(async (id) => {
      if (first) {
        first = false;
        await gate; // the end flow is parked right where it used to hold a stale view
      }
      return flush(id);
    });
    const ending = h.session.end('user');
    await tick(30);
    expect(h.session.state).toBe('ended');
    await h.session.renameSpeaker('spk-1', 'Ayşe');
    gateOpen();
    await ending;
    await h.session.settled();
    const dir = h.store.sessionDir(h.session.id);
    expect(readFileSync(join(dir, 'transcript.md'), 'utf8')).toContain('**[00:00:00] Ayşe (tr)** Merhaba.');
    expect(readFileSync(join(dir, 'transcript.txt'), 'utf8')).toContain('[00:00:00] Ayşe (tr) Merhaba.');
    expect(JSON.parse(readFileSync(join(dir, 'speakers.json'), 'utf8')).speakers[0].displayName).toBe('Ayşe');
    h.session.dispose();
  });

  it('a rename that lands while final notes are being written is in notes.md and the transcripts that follow', async () => {
    const h = await diarized({ translator: instantTranslator });
    h.stt.current.final('Merhaba.', 'tr', 0, 1500, '1');
    await tick();
    h.notes.impl = async (req) =>
      fakeNotes({
        sessionId: req.sessionId,
        language: req.language,
        keyPoints: [{ text: 'Nokta', sourceSegmentIds: [], speakerIds: ['spk-1'] }],
        coveredSegmentCount: 1,
      });
    await h.session.end('user');
    await h.session.renameSpeaker('spk-1', 'Ayşe'); // while the notes run or right after
    await h.session.settled();
    const dir = h.store.sessionDir(h.session.id);
    expect(readFileSync(join(dir, 'notes.md'), 'utf8')).toContain('- Nokta _(Ayşe)_');
    expect(readFileSync(join(dir, 'transcript.md'), 'utf8')).toContain('Ayşe (tr)');
    h.session.dispose();
  });
});
