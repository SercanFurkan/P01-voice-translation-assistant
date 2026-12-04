import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Translator } from '@p01/shared';
import { parseConfig } from '../src/config';
import { silentLogger } from '../src/log';
import { Session } from '../src/session/session';
import { FileSessionStore, type SessionStore } from '../src/storage/session-store';
import { SpeakerRegistry } from '../src/speakers/registry';
import { openHarness, tick } from './helpers/fakes';
import { BACKENDS, openBackend } from './helpers/store-backends';
import { makeTmpDir } from './helpers/tmp';
import { SAMPLE_ID, sampleView } from './helpers/sample';

const instantTranslator: Translator = {
  model: 'instant',
  async translate(req) {
    return { segmentId: req.segmentId, text: `[${req.targetLanguage}] ${req.text}`, targetLanguage: req.targetLanguage, model: 'instant', latencyMs: 1 };
  },
};

const newStore = () => new FileSessionStore(makeTmpDir('p01-spk-'), silentLogger);

/** An ended v2-style folder (no speakers.json), written by the real store. */
async function writeFolder(store: SessionStore, id: string, segmentExtra: Record<string, unknown>[] = [{}, {}]) {
  const view = sampleView({ sessionId: id });
  await store.init(view);
  await store.writeRecord(view);
  for (const [i, extra] of segmentExtra.entries()) {
    await store.appendSegment(id, { ...view.segments[i]!, ...extra });
  }
  await store.flush(id);
  return view;
}

describe('speakers.json', () => {
  it('is written atomically (no temp files left) with version, revision, speakers and bindings', async () => {
    const store = newStore();
    const reg = new SpeakerRegistry();
    reg.bindFinal(0, '1');
    reg.bindFinal(1, '1');
    reg.rename('spk-1', 'Ayşe');
    await store.writeSpeakers(SAMPLE_ID, reg.toFile());
    const dir = store.sessionDir(SAMPLE_ID);
    expect(readdirSync(dir)).toEqual(['speakers.json']);
    const file = JSON.parse(readFileSync(join(dir, 'speakers.json'), 'utf8'));
    expect(file).toMatchObject({
      version: 1,
      revision: 3,
      bindings: { 's0:1': 'spk-1', 's1:1': 'spk-2' },
      speakers: [{ id: 'spk-1', displayName: 'Ayşe', origin: 'manual', baseOrigin: 'diarization' }, { id: 'spk-2' }],
    });
  });

  it('a failing write is reported through the store failure path and marks the session dirty', async () => {
    const onWriteError = vi.fn();
    const store = new FileSessionStore(makeTmpDir('p01-spk-'), silentLogger, { onWriteError });
    // make the session directory impossible to create: a file where the directory should be
    mkdirSync(join(store.dataDir, 'sessions'), { recursive: true });
    writeFileSync(join(store.dataDir, 'sessions', SAMPLE_ID), 'in the way');
    expect(await store.writeSpeakers(SAMPLE_ID, new SpeakerRegistry().toFile())).toBe(false);
    expect(onWriteError).toHaveBeenCalledTimes(1);
    expect(store.isDirty(SAMPLE_ID)).toBe(true);
  });

  it('is queued before a segment event enqueued after it (the speaker exists on disk before the segment)', async () => {
    const h = await openHarness({ config: { diarization: true } });
    const seen: string[] = [];
    const orig = h.store.appendSegment.bind(h.store);
    vi.spyOn(h.store, 'appendSegment').mockImplementation((id, seg) => {
      // at the time the segment write is enqueued, speakers.json is already queued (and runs first)
      seen.push(JSON.stringify(h.session.speakers.toFile().speakers.map((s) => s.id)));
      return orig(id, seg);
    });
    h.stt.current.final('Merhaba.', 'tr', 0, 1500, '1');
    await h.store.flush(h.session.id);
    expect(seen).toEqual(['["spk-1"]']);
    const dir = h.store.sessionDir(h.session.id);
    expect(JSON.parse(readFileSync(join(dir, 'speakers.json'), 'utf8')).speakers[0].id).toBe('spk-1');
    h.session.dispose();
  });
});

describe.each(BACKENDS)('load with speakers (%s)', (backend) => {
  async function folder(extra: Record<string, unknown>[] = [{}, {}]) {
    const h = openBackend(backend);
    await writeFolder(h.store, SAMPLE_ID, extra);
    return h.store;
  }

  it('sessions without a speakers file load with no speakers and revision 0', async () => {
    const view = (await (await folder()).load(SAMPLE_ID))!;
    expect(view.speakers).toEqual([]);
    expect(view.speakersRevision).toBe(0);
    expect(view.segments.every((s) => s.speakerId === undefined)).toBe(true);
  });

  it('a segment that references an unknown speaker gets a synthesized speaker', async () => {
    const view = (await (await folder([{ speakerId: 'spk-2' }, { speakerId: 'spk-1' }])).load(SAMPLE_ID))!;
    expect(view.speakers).toEqual([
      { id: 'spk-1', ordinal: 1, label: 'Speaker 1', displayName: null, origin: 'diarization', mergedInto: null },
      { id: 'spk-2', ordinal: 2, label: 'Speaker 2', displayName: null, origin: 'diarization', mergedInto: null },
    ]);
  });

  it('writeSpeakers round-trips speakers, revision and bindings', async () => {
    const store = await folder([{ speakerId: 'spk-1' }, { speakerId: 'spk-2' }]);
    const reg = new SpeakerRegistry();
    reg.bindFinal(0, '1');
    reg.bindFinal(1, '2');
    reg.rename('spk-1', 'Ayşe');
    reg.merge(['spk-2'], 'spk-1');
    await store.writeSpeakers(SAMPLE_ID, reg.toFile());
    const view = (await store.load(SAMPLE_ID))!;
    expect(view.speakers).toEqual(reg.list());
    expect(view.speakersRevision).toBe(reg.revision);
    expect(view.speakerState).toEqual(reg.toFile());
  });

  it('merge chains and cycles in a damaged file are repaired on load', async () => {
    const store = await folder([{ speakerId: 'spk-1' }, { speakerId: 'spk-3' }]);
    const mk = (n: number, mergedInto: string | null) => ({
      id: `spk-${n}`, ordinal: n, label: `Speaker ${n}`, displayName: null, origin: 'diarization', baseOrigin: 'diarization', mergedInto,
    });
    await store.writeSpeakers(SAMPLE_ID, {
      version: 1,
      revision: 5,
      speakers: [mk(1, 'spk-2'), mk(2, 'spk-3'), mk(3, 'spk-4'), mk(4, 'spk-3')],
      bindings: {},
    } as never);
    const view = (await store.load(SAMPLE_ID))!;
    const byId = new Map(view.speakers.map((s) => [s.id, s]));
    for (const s of view.speakers) {
      if (s.mergedInto !== null) expect(byId.get(s.mergedInto)!.mergedInto).toBeNull(); // flat
    }
    expect(view.speakersRevision).toBeGreaterThan(5);
  });

  it('notes speakersRevision is loaded when given and absent otherwise', async () => {
    const store = await folder();
    await store.writeNotes(SAMPLE_ID, { live: null, final: [] });
    expect((await store.load(SAMPLE_ID))!.notesSpeakersRevision).toBeUndefined();
    await store.writeNotes(SAMPLE_ID, { live: null, final: [], speakersRevision: 4 });
    expect((await store.load(SAMPLE_ID))!.notesSpeakersRevision).toBe(4);
  });
});

describe('FileSessionStore.load with speakers', () => {
  it('v2 folders without speakers.json load with no speakers and revision 0', async () => {
    const store = newStore();
    await writeFolder(store, SAMPLE_ID);
    const view = (await store.load(SAMPLE_ID))!;
    expect(view.speakers).toEqual([]);
    expect(view.speakersRevision).toBe(0);
    expect(view.segments.every((s) => s.speakerId === undefined)).toBe(true);
  });

  it('round trip: speakers, revision, bindings and speakerId of segments come back', async () => {
    const h = await openHarness({ config: { diarization: true }, translator: instantTranslator });
    h.stt.current.final('Bir.', 'tr', 0, 1500, '1');
    h.stt.current.final('Iki.', 'tr', 500, 2000, '2');
    await h.session.renameSpeaker('spk-1', 'Ayşe');
    await h.session.mergeSpeakers(['spk-2'], 'spk-1');
    await h.session.end('user');
    await h.session.settled();
    const live = h.session.view();
    const view = (await h.store.load(h.session.id))!;
    expect(view.speakers).toEqual(live.speakers);
    expect(view.speakers.map((s) => [s.id, s.displayName, s.mergedInto])).toEqual([['spk-1', 'Ayşe', null], ['spk-2', null, 'spk-1']]);
    expect(view.speakersRevision).toBe(live.speakersRevision);
    expect(view.segments.map((s) => s.speakerId)).toEqual(['spk-1', 'spk-2']);
    expect(view.config.diarization).toBe(true);
    expect(view.speakerState!.bindings).toEqual({ 's0:1': 'spk-1', 's0:2': 'spk-2' });
    h.session.dispose();
  });

  it('a segment that references a speaker missing from the file (crash between writes) gets a synthesized speaker', async () => {
    const store = newStore();
    await writeFolder(store, SAMPLE_ID, [{ speakerId: 'spk-2' }, { speakerId: 'spk-1' }]);
    const view = (await store.load(SAMPLE_ID))!;
    expect(view.speakers).toEqual([
      { id: 'spk-1', ordinal: 1, label: 'Speaker 1', displayName: null, origin: 'diarization', mergedInto: null },
      { id: 'spk-2', ordinal: 2, label: 'Speaker 2', displayName: null, origin: 'diarization', mergedInto: null },
    ]);
  });

  it('a corrupt or truncated speakers.json is treated like a lost one and does not break the load', async () => {
    const store = newStore();
    await writeFolder(store, SAMPLE_ID, [{ speakerId: 'spk-1' }, {}]);
    writeFileSync(join(store.sessionDir(SAMPLE_ID), 'speakers.json'), '{"version":1,"revision":3,"speakers":[{"id":"spk-1"');
    const view = (await store.load(SAMPLE_ID))!;
    expect(view.speakers.map((s) => s.id)).toEqual(['spk-1']);
    expect(view.segments).toHaveLength(2);
  });

  it('merge chains and cycles in a damaged file are repaired on load', async () => {
    const store = newStore();
    await writeFolder(store, SAMPLE_ID, [{ speakerId: 'spk-1' }, { speakerId: 'spk-3' }]);
    const mk = (n: number, mergedInto: string | null) => ({
      id: `spk-${n}`, ordinal: n, label: `Speaker ${n}`, displayName: null, origin: 'diarization', baseOrigin: 'diarization', mergedInto,
    });
    writeFileSync(
      join(store.sessionDir(SAMPLE_ID), 'speakers.json'),
      JSON.stringify({ version: 1, revision: 5, speakers: [mk(1, 'spk-2'), mk(2, 'spk-3'), mk(3, 'spk-4'), mk(4, 'spk-3')], bindings: {} }),
    );
    const view = (await store.load(SAMPLE_ID))!;
    const byId = new Map(view.speakers.map((s) => [s.id, s]));
    for (const s of view.speakers) {
      if (s.mergedInto !== null) expect(byId.get(s.mergedInto)!.mergedInto).toBeNull(); // flat
    }
    expect(view.speakersRevision).toBeGreaterThan(5);
  });

  it('a restored session resumes from the stored registry: rename works and survives another load', async () => {
    const h = await openHarness({ config: { diarization: true }, translator: instantTranslator });
    h.stt.current.final('Bir.', 'tr', 0, 1500, '1');
    await h.session.end('user');
    await h.session.settled();
    const id = h.session.id;
    h.session.dispose();

    const view = (await h.store.load(id))!;
    const restored = Session.restore(view, h.deps);
    expect(restored.speakers.list()).toEqual(view.speakers);
    expect(restored.speakers.revision).toBe(view.speakersRevision);
    expect(await restored.renameSpeaker('spk-1', 'Ayşe')).toMatchObject({ ok: true, changed: true });
    expect(restored.speakers.revision).toBe(view.speakersRevision + 1);
    // a restored (ended) session re-renders the files; the new load sees the name
    const again = (await h.store.load(id))!;
    expect(again.speakers[0]).toMatchObject({ displayName: 'Ayşe', origin: 'manual' });
    // base origin survives: a reset returns to diarization
    await restored.renameSpeaker('spk-1', null);
    expect((await h.store.load(id))!.speakers[0]).toMatchObject({ displayName: null, origin: 'diarization' });
    restored.dispose();
  });
});

describe('notes.json speakersRevision', () => {
  it('is written when given, loaded as notesSpeakersRevision, and absent otherwise', async () => {
    const store = newStore();
    const id = SAMPLE_ID;
    await writeFolder(store, id);
    await store.writeNotes(id, { live: null, final: [] });
    await store.flush(id);
    expect(JSON.parse(readFileSync(join(store.sessionDir(id), 'notes.json'), 'utf8'))).not.toHaveProperty('speakersRevision');
    expect((await store.load(id))!.notesSpeakersRevision).toBeUndefined();
    await store.writeNotes(id, { live: null, final: [], speakersRevision: 4 });
    await store.flush(id);
    expect(JSON.parse(readFileSync(join(store.sessionDir(id), 'notes.json'), 'utf8')).speakersRevision).toBe(4);
    expect((await store.load(id))!.notesSpeakersRevision).toBe(4);
  });
});

describe('v2 folders stay byte-identical when written again', () => {
  it('the session record and segment lines of a session without speakers have no speaker keys', async () => {
    const h = await openHarness({ translator: instantTranslator });
    h.stt.current.final('Bir.', 'tr', 0, 500);
    await h.session.end('user');
    await h.session.settled();
    const dir = h.store.sessionDir(h.session.id);
    expect(readdirSync(dir).sort()).not.toContain('speakers.json');
    const segments = readFileSync(join(dir, 'segments.jsonl'), 'utf8');
    expect(segments).not.toContain('speakerId');
    const record = JSON.parse(readFileSync(join(dir, 'session.json'), 'utf8'));
    expect(record.version).toBe(2);
    expect(record.config.diarization).toBe(false);
    h.session.dispose();
    await tick();
  });
});

describe('config', () => {
  it('DIARIZATION reaches the session config through AppConfig', () => {
    expect(parseConfig({ DIARIZATION: 'true' }).diarization).toBe(true);
  });
});
