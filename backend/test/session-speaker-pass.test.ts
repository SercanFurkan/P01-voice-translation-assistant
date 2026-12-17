import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PostDiarizationRequest, PostDiarizationResult, PostDiarizationToken, PostDiarizeOptions, PostDiarizer, ServerMessageV3 } from '@p01/shared';
import { openHarness, tick, type Harness } from './helpers/fakes';
import { tempAudioDir } from '../src/session/audio-retention';
import { toV2 } from '../src/ws/v2-projection';
import type { UsageLedger, UsageMeter } from '../src/usage/ledger';

/** Fake Soniox async client behind the PostDiarizer contract: records calls and checks the audio file it gets. */
class FakePostDiarizer implements PostDiarizer {
  readonly provider = 'fake-async';
  readonly model = 'stt-async-v6';
  requests: PostDiarizationRequest[] = [];
  /** File size seen while the call ran (the audio must exist during the call). */
  seenBytes: number[] = [];
  tokens: PostDiarizationToken[] = [];
  /** 'ok' | 'fail' | 'hang' (resolves only on abort). */
  mode: 'ok' | 'fail' | 'hang' = 'ok';
  aborted = false;

  async diarize(request: PostDiarizationRequest, options: { signal?: AbortSignal } = {}): Promise<PostDiarizationResult> {
    this.requests.push(request);
    this.seenBytes.push(statSync(request.audioPath).size);
    if (this.mode === 'fail') throw Object.assign(new Error('Speech service error (HTTP 500)'), { code: 'STT_UNAVAILABLE', retryable: true });
    if (this.mode === 'hang') {
      await new Promise<void>((_resolve, reject) => {
        options.signal?.addEventListener('abort', () => {
          this.aborted = true;
          reject(options.signal?.reason);
        });
      });
    }
    return { tokens: this.tokens, audioMs: request.audioMs };
  }
}

const ENV = { DIARIZATION: 'true' };
const SEG_MS = 2000;
/** Final i covers [i*2000, i*2000+2000) of the session timeline. */
const say = (h: Harness, i: number, text: string, label: string): void => h.stt.current.final(text, 'en', i * SEG_MS, i * SEG_MS + SEG_MS, label);
/** One async token over the inner part of segment i. */
const tok = (i: number, speaker: string): PostDiarizationToken => ({ startMs: i * SEG_MS + 100, endMs: i * SEG_MS + 1900, speaker });

async function pass(over: Partial<Parameters<typeof openHarness>[0]> = {}, diarizer = new FakePostDiarizer()) {
  const h = await openHarness({ env: ENV, config: { diarization: true, sourceLanguage: 'en', targetLanguage: 'tr' }, postDiarizer: diarizer, ...over });
  return { h, diarizer };
}

/** End the meeting (translations answered) and wait for everything, notes included. */
async function endAndSettle(h: Harness): Promise<void> {
  const ending = h.session.end('user');
  for (let i = 0; i < 20; i++) {
    for (const c of h.translator.calls.splice(0)) c.succeed();
    await tick();
  }
  await ending;
  await h.session.settled();
}

const audioFiles = (h: Harness): string[] => {
  const dir = tempAudioDir(h.deps.config.dataDir);
  return existsSync(dir) ? readdirSync(dir) : [];
};

/** The 6-person meeting of the first real test, where live diarization gave 4 labels. */
const LIVE = ['1', '1', '2', '2', '3', '4', '1', '1', '2', '2', '3', '4'];
const TRUTH = ['R', 'S', 'T', 'U', 'V', 'W', 'R', 'S', 'T', 'U', 'V', 'W'];
const TEXTS = [
  "Hello, I'm Rita, managing director.",
  "And I'm Sue Carpenter, the new HR manager.",
  "Hi, I'm Tom.",
  'Yes, that works for me.',
  'Budget is fine.',
  'I will send the slides.',
  'Let us start with the agenda.',
  'Hiring is on track.',
  'The launch is on Friday.',
  'Sure, I can help.',
  'Marketing needs more time.',
  'I will book the room.',
];

async function sixPersonMeeting(over: Partial<Parameters<typeof openHarness>[0]> = {}) {
  const { h, diarizer } = await pass(over);
  h.session.writeAudio(new Uint8Array(LIVE.length * SEG_MS * 32));
  LIVE.forEach((label, i) => say(h, i, TEXTS[i]!, label));
  diarizer.tokens = TRUTH.map((label, i) => tok(i, label));
  return { h, diarizer };
}

describe('post-meeting speaker pass (session)', () => {
  it('6 speakers where live had 4: re-attributes, names from intros, persists, notes get the corrected speakers', async () => {
    const { h, diarizer } = await sixPersonMeeting();
    expect(h.session.speakers.list().map((s) => s.displayName)).toEqual(['Rita / Sue Carpenter', 'Tom', null, null]);
    await tick(20);
    expect(audioFiles(h)).toEqual([`${h.session.id}.pcm`]);
    h.sink.clear();
    await endAndSettle(h);

    expect(diarizer.requests).toHaveLength(1);
    expect(diarizer.requests[0]).toMatchObject({ audioMs: 24_000, languageHints: ['en', 'tr'], clientReferenceId: h.session.id });
    expect(diarizer.seenBytes).toEqual([24_000 * 32]);

    const roots = h.session.speakers.list().filter((s) => s.mergedInto === null);
    expect(roots.map((s) => [s.id, s.displayName])).toEqual([
      ['spk-1', 'Rita'],
      ['spk-2', 'Tom'],
      ['spk-3', null],
      ['spk-4', null],
      ['spk-5', 'Sue Carpenter'],
      ['spk-6', null],
    ]);
    expect(h.session.segments.map((s) => s.speakerId)).toEqual(['spk-1', 'spk-5', 'spk-2', 'spk-6', 'spk-3', 'spk-4', 'spk-1', 'spk-5', 'spk-2', 'spk-6', 'spk-3', 'spk-4']);
    // Text, ids and translations are never changed.
    expect(h.session.segments.map((s) => s.text)).toEqual(TEXTS);
    expect(h.session.segments.every((s) => s.translation?.status === 'done')).toBe(true);

    // The final notes ran once, after the pass, with the corrected attribution.
    expect(h.notes.calls).toHaveLength(1);
    expect(h.notes.calls[0]!.speakers?.map((s) => s.id)).toEqual(['spk-1', 'spk-2', 'spk-3', 'spk-4', 'spk-5', 'spk-6']);
    expect(h.notes.calls[0]!.segments[1]!.speakerId).toBe('spk-5');

    // Message order: session.ended (pass running) -> speakers.update -> re-sent finals (v3 only) -> notes.status -> notes.ready.
    const msgs = h.sink.messages;
    const ended = msgs.find((m) => m.type === 'session.ended') as Extract<ServerMessageV3, { type: 'session.ended' }>;
    expect(ended.notes.speakerPass).toBe('running');
    const seq = msgs.map((m) => m.type).filter((t) => ['session.ended', 'speakers.update', 'transcript.final', 'notes.status', 'notes.ready'].includes(t));
    expect(seq.slice(0, 7)).toEqual(['session.ended', 'speakers.update', 'transcript.final', 'transcript.final', 'transcript.final', 'transcript.final', 'notes.status']);
    expect(seq).toContain('notes.ready');
    const resent = msgs.map((m, i) => ({ m, i })).filter(({ m }) => m.type === 'transcript.final');
    expect(resent.every(({ i }) => h.sink.v3Only.has(i))).toBe(true);
    const firstStatus = msgs.find((m) => m.type === 'notes.status') as Extract<ServerMessageV3, { type: 'notes.status' }>;
    expect(firstStatus.notes).not.toHaveProperty('speakerPass');
    expect(firstStatus.notes.variants[0]!.status).toBe('pending');

    // Stored: segments and speakers (what GET /segments and ended-meeting views load).
    const stored = await h.store.load(h.session.id);
    expect(stored!.segments.map((s) => s.speakerId)).toEqual(h.session.segments.map((s) => s.speakerId));
    expect(stored!.speakers.filter((s) => s.mergedInto === null)).toHaveLength(6);
    expect(stored!.notes).not.toHaveProperty('speakerPass');
    // The audio is gone.
    expect(audioFiles(h)).toEqual([]);
  });

  it('a manual rename survives and goes with the best-overlapping cluster; an unpaired named live speaker is merged with its name', async () => {
    const { h, diarizer } = await pass();
    h.session.writeAudio(new Uint8Array(8 * SEG_MS * 32));
    say(h, 0, 'Good morning.', '1');
    say(h, 1, 'Morning.', '2');
    say(h, 2, 'Let us begin.', '1');
    say(h, 3, 'We ship on Friday.', '3'); // live split person A into a third label
    await h.session.renameSpeaker('spk-1', 'Boss');
    await h.session.renameSpeaker('spk-3', 'Ayşe');
    diarizer.tokens = [tok(0, 'A'), tok(1, 'B'), tok(2, 'A'), tok(3, 'B')];
    await endAndSettle(h);
    expect(h.session.speakers.get('spk-1')).toMatchObject({ displayName: 'Boss', origin: 'manual' });
    // spk-3 had no partner: merged into B's speaker (spk-2, unnamed), which adopts the manual name.
    expect(h.session.speakers.get('spk-3')).toMatchObject({ mergedInto: 'spk-2' });
    expect(h.session.speakers.get('spk-2')).toMatchObject({ displayName: 'Ayşe', origin: 'manual' });
    expect(h.session.segments.map((s) => s.speakerId)).toEqual(['spk-1', 'spk-2', 'spk-1', 'spk-3']); // spk-3 resolves to spk-2
  });

  it('the local audio is deleted as soon as the upload is done, while the transcription still runs (review)', async () => {
    let release!: () => void;
    let presentAfterUpload: string[] | null = null;
    class UploadingDiarizer extends FakePostDiarizer {
      override async diarize(request: PostDiarizationRequest, options: PostDiarizeOptions = {}): Promise<PostDiarizationResult> {
        this.requests.push(request);
        options.onUploaded?.();
        await tick(20);
        presentAfterUpload = audioFiles(h);
        await new Promise<void>((r) => (release = r));
        return { tokens: [], audioMs: request.audioMs };
      }
    }
    const { h } = await pass({}, new UploadingDiarizer());
    h.session.writeAudio(new Uint8Array(SEG_MS * 32));
    say(h, 0, 'Hello.', '1');
    const ending = endAndSettle(h);
    while (presentAfterUpload === null) await tick(10);
    expect(presentAfterUpload).toEqual([]);
    release();
    await ending;
    expect(h.notes.calls).toHaveLength(1);
  });

  it('a rename during the pass does not mark the notes stale (they are generated after it)', async () => {
    let release!: () => void;
    let entered = false;
    class SlowDiarizer extends FakePostDiarizer {
      override async diarize(request: PostDiarizationRequest): Promise<PostDiarizationResult> {
        entered = true;
        await new Promise<void>((r) => (release = r));
        return { tokens: [], audioMs: request.audioMs };
      }
    }
    const { h } = await pass({}, new SlowDiarizer());
    h.session.writeAudio(new Uint8Array(SEG_MS * 32));
    say(h, 0, 'Hello.', '1');
    const ending = endAndSettle(h);
    while (!entered) await tick(10);
    const renamed = await h.session.renameSpeaker('spk-1', 'Rita');
    expect(renamed).toMatchObject({ ok: true, notesStale: false });
    release();
    await ending;
    expect(h.notes.calls[0]!.speakers?.[0]).toMatchObject({ displayName: 'Rita' });
    expect((await h.session.renameSpeaker('spk-1', 'Rita B')) as { notesStale: boolean }).toMatchObject({ notesStale: true });
  });

  it('an error while ending never leaves the pass running or the audio on disk', async () => {
    const { h, diarizer } = await pass();
    h.session.writeAudio(new Uint8Array(SEG_MS * 32));
    say(h, 0, 'Hello.', '1');
    await tick(20);
    expect(audioFiles(h)).toHaveLength(1);
    h.store.writeTranscripts = () => {
      throw new Error('disk gone');
    };
    const ending = h.session.end('user').catch(() => undefined);
    for (let i = 0; i < 20; i++) {
      for (const c of h.translator.calls.splice(0)) c.succeed();
      await tick();
    }
    await ending;
    await h.session.settled().catch(() => undefined);
    await tick(20);
    expect(h.session.notes.info().speakerPass).toBeUndefined();
    expect(audioFiles(h)).toEqual([]);
    expect(diarizer.requests).toHaveLength(0);
  });

  it('a named speaker is never merged into another named one: it stays, its segments still move (review)', async () => {
    const { h, diarizer } = await pass();
    h.session.writeAudio(new Uint8Array(8 * SEG_MS * 32));
    say(h, 0, 'Good morning.', '1');
    say(h, 1, 'Morning.', '2');
    say(h, 2, 'Let us begin.', '1');
    say(h, 3, 'We ship on Friday.', '3');
    await h.session.renameSpeaker('spk-2', 'Bob');
    await h.session.renameSpeaker('spk-3', 'Ayşe');
    diarizer.tokens = [tok(0, 'A'), tok(1, 'B'), tok(2, 'A'), tok(3, 'B')];
    await endAndSettle(h);
    expect(h.session.speakers.get('spk-3')).toMatchObject({ displayName: 'Ayşe', origin: 'manual', mergedInto: null });
    expect(h.session.speakers.get('spk-2')).toMatchObject({ displayName: 'Bob', origin: 'manual' });
    expect(h.session.segments.map((s) => s.speakerId)).toEqual(['spk-1', 'spk-2', 'spk-1', 'spk-2']);
  });

  it('consent given with the old "no audio is kept" notice: no audio is kept, no pass', async () => {
    const consent = { noticeVersion: '2026-12-02.1', method: 'user_confirmed' as const, confirmedAt: new Date().toISOString(), userId: null, recordedAt: new Date().toISOString() };
    const { h, diarizer } = await pass({ consent });
    h.session.writeAudio(new Uint8Array(3200));
    await tick(20);
    expect(audioFiles(h)).toEqual([]);
    say(h, 0, 'Hello.', '1');
    await endAndSettle(h);
    expect(diarizer.requests).toHaveLength(0);
    expect(h.notes.calls).toHaveLength(1);
    // The current notice keeps it.
    const now = await pass({ consent: { ...consent, noticeVersion: '2026-12-17.1' } });
    now.h.session.writeAudio(new Uint8Array(3200));
    await tick(20);
    expect(audioFiles(now.h)).toHaveLength(1);
    now.h.session.dispose();
  });

  it('the pass deadline is capped (POST_DIARIZATION_MAX_TIMEOUT_MS): notes never wait longer', async () => {
    const { h, diarizer } = await pass({ env: { ...ENV, POST_DIARIZATION_TIMEOUT_MS: '1000', POST_DIARIZATION_MAX_TIMEOUT_MS: '1000' } });
    diarizer.mode = 'hang';
    h.session.writeAudio(new Uint8Array(60_000 * 32)); // uncapped: 1000 + 30 000 ms
    say(h, 0, 'Hello.', '1');
    const started = Date.now();
    await endAndSettle(h);
    expect(Date.now() - started).toBeLessThan(5000);
    expect(diarizer.aborted).toBe(true);
    expect(h.notes.calls).toHaveLength(1);
  });

  it('channel speakers are never re-attributed', async () => {
    const { h, diarizer } = await pass();
    h.session.writeAudio(new Uint8Array(4 * SEG_MS * 32));
    say(h, 0, 'Hello.', '1');
    say(h, 1, 'Hi there.', '2');
    h.session.autoNameSpeaker('spk-2', 'Others', 'channel');
    diarizer.tokens = [tok(0, 'A'), tok(1, 'A')];
    await endAndSettle(h);
    expect(h.session.segments.map((s) => s.speakerId)).toEqual(['spk-1', 'spk-2']);
    expect(h.session.speakers.get('spk-2')).toMatchObject({ displayName: 'Others', origin: 'channel', mergedInto: null });
  });

  it('timeout: live attribution kept, notes still generated, provider call aborted, audio deleted', async () => {
    const { h, diarizer } = await pass({ env: { ...ENV, POST_DIARIZATION_TIMEOUT_MS: '1000' } });
    diarizer.mode = 'hang';
    h.session.writeAudio(new Uint8Array(100 * 32)); // limit = 1000 + 50 ms
    say(h, 0, "Hi, I'm Rita.", '1');
    const before = h.session.speakers.list();
    await endAndSettle(h);
    expect(diarizer.aborted).toBe(true);
    expect(h.session.speakers.list()).toEqual(before);
    expect(h.session.segments[0]!.speakerId).toBe('spk-1');
    expect(h.notes.calls).toHaveLength(1);
    expect(h.session.notes.info().variants[0]!.status).toBe('ready');
    expect(audioFiles(h)).toEqual([]);
  });

  it('provider error: live attribution kept, notes generated, audio deleted', async () => {
    const { h, diarizer } = await pass();
    diarizer.mode = 'fail';
    h.session.writeAudio(new Uint8Array(SEG_MS * 32));
    say(h, 0, 'Hello.', '1');
    await endAndSettle(h);
    expect(h.session.segments[0]!.speakerId).toBe('spk-1');
    expect(h.notes.calls).toHaveLength(1);
    expect(audioFiles(h)).toEqual([]);
  });

  it('empty meeting, server shutdown and dispose: no pass, audio deleted', async () => {
    const empty = await pass();
    empty.h.session.writeAudio(new Uint8Array(3200));
    await endAndSettle(empty.h);
    expect(empty.diarizer.requests).toHaveLength(0);
    expect(audioFiles(empty.h)).toEqual([]);

    const shut = await pass();
    shut.h.session.writeAudio(new Uint8Array(3200));
    say(shut.h, 0, 'Hello.', '1');
    const ending = shut.h.session.end('server_shutdown');
    for (let i = 0; i < 5; i++) {
      for (const c of shut.h.translator.calls.splice(0)) c.succeed();
      await tick();
    }
    await ending;
    await shut.h.session.settled();
    expect(shut.diarizer.requests).toHaveLength(0);
    expect(audioFiles(shut.h)).toEqual([]);

    const gone = await pass();
    gone.h.session.writeAudio(new Uint8Array(3200));
    await gone.h.session.dispose();
    await gone.h.session.settled();
    expect(audioFiles(gone.h)).toEqual([]);
  });

  it('dispose during the pass aborts it, deletes the audio and starts no notes', async () => {
    const { h, diarizer } = await pass();
    diarizer.mode = 'hang';
    h.session.writeAudio(new Uint8Array(SEG_MS * 32));
    say(h, 0, 'Hello.', '1');
    const ending = h.session.end('user');
    for (let i = 0; i < 5; i++) {
      for (const c of h.translator.calls.splice(0)) c.succeed();
      await tick();
    }
    await ending;
    await tick(10);
    expect(diarizer.requests).toHaveLength(1);
    h.session.dispose();
    await h.session.settled();
    expect(diarizer.aborted).toBe(true);
    expect(h.notes.calls).toHaveLength(0);
    expect(audioFiles(h)).toEqual([]);
  });

  it('POST_DIARIZATION=false, diarization off or no provider (mock mode): no audio file is ever written', async () => {
    const off = await pass({ env: { ...ENV, POST_DIARIZATION: 'false' } });
    const nodiar = await pass({ config: { diarization: false } });
    const mock = await openHarness({ env: ENV, config: { diarization: true } });
    for (const h of [off.h, nodiar.h, mock]) {
      h.session.writeAudio(new Uint8Array(3200));
      say(h, 0, 'Hello.', '1');
      await endAndSettle(h);
      expect(audioFiles(h)).toEqual([]);
      expect(h.notes.calls).toHaveLength(1);
    }
    expect(off.diarizer.requests).toHaveLength(0);
    expect(nodiar.diarizer.requests).toHaveLength(0);
    // POST_DIARIZATION defaults to DIARIZATION: a per-session v3 override alone does not keep audio.
    const perSession = await pass({ env: {} });
    perSession.h.session.writeAudio(new Uint8Array(3200));
    expect(audioFiles(perSession.h)).toEqual([]);
    perSession.h.session.dispose();
  });

  it('over POST_DIARIZATION_MAX_MINUTES: pass skipped, live speakers kept', async () => {
    const { h, diarizer } = await pass({ env: { ...ENV, POST_DIARIZATION_MAX_MINUTES: '1' } });
    h.session.writeAudio(new Uint8Array(61_000 * 32));
    say(h, 0, 'Hello.', '1');
    await endAndSettle(h);
    expect(diarizer.requests).toHaveLength(0);
    expect(audioFiles(h)).toEqual([]);
    expect(h.notes.calls).toHaveLength(1);
  });

  it('v2 clients get nothing new: speakerPass and the re-sent finals never pass the v2 projection', async () => {
    const { h } = await sixPersonMeeting();
    h.sink.clear();
    await endAndSettle(h);
    const v2 = h.sink.messages.filter((_m, i) => !h.sink.v3Only.has(i)).map((m) => toV2(m)).filter((m) => m !== null);
    const json = JSON.stringify(v2);
    expect(json).not.toContain('speakerPass');
    expect(json).not.toContain('speakerId');
    expect(v2.filter((m) => m.type === 'transcript.final')).toHaveLength(0);
    const ended = v2.find((m) => m.type === 'session.ended')!;
    expect(Object.keys((ended as { notes: object }).notes)).toEqual(['variants']);
  });

  it('timeline across a reconnect gap: recorded audio = session timeline, a new stream label maps back to the same person', async () => {
    const { h, diarizer } = await pass({ supervisor: { backoffMs: [0] } });
    h.session.writeAudio(new Uint8Array(2 * SEG_MS * 32));
    say(h, 0, 'Before the drop.', '1');
    say(h, 1, 'Other person.', '2');
    h.stt.current.drop();
    h.session.writeAudio(new Uint8Array(2 * SEG_MS * 32)); // arrives while reconnecting: buffered in the ring
    await tick(20);
    expect(h.stt.streams).toHaveLength(2);
    // The new stream restarts its numbering and its times are stream-relative; the supervisor adds the offset.
    const offset = 2 * SEG_MS;
    h.stt.current.final('After the drop.', 'en', 0, SEG_MS, '1');
    h.stt.current.final('Other again.', 'en', SEG_MS, 2 * SEG_MS, '2');
    expect(h.session.segments.map((s) => [s.startMs, s.speakerId])).toEqual([
      [0, 'spk-1'],
      [2000, 'spk-2'],
      [offset, 'spk-3'],
      [offset + SEG_MS, 'spk-4'],
    ]);
    diarizer.tokens = [tok(0, 'A'), tok(1, 'B'), tok(2, 'A'), tok(3, 'B')];
    const receivedMs = h.session.audioMsReceived;
    await endAndSettle(h);
    expect(diarizer.requests[0]!.audioMs).toBe(receivedMs);
    expect(diarizer.seenBytes[0]).toBe(receivedMs * 32);
    // Same people again: the stream-2 speakers are merged into the stream-1 ones.
    expect(h.session.speakers.list().filter((s) => s.mergedInto === null).map((s) => s.id)).toEqual(['spk-1', 'spk-2']);
    expect(h.session.speakers.get('spk-3')!.mergedInto).toBe('spk-1');
    expect(h.session.speakers.get('spk-4')!.mergedInto).toBe('spk-2');
  });

  it('records the async STT cost on the session meter and counts the outcome in the metrics', async () => {
    const post: Array<[string, number]> = [];
    const meter = { addAudioMs() {}, addTranslation() {}, addNotes() {}, addPostStt: (m: string, ms: number) => void post.push([m, ms]), totals: () => ({ sttAudioMs: 0, translationTokens: 0, costUsd: 0 }) } as UsageMeter;
    const usage = { meter: () => meter, release() {} } as unknown as UsageLedger;
    const outcomes: string[] = [];
    const metrics = new Proxy({}, { get: (_t, key) => (key === 'postDiarization' ? (o: string) => void outcomes.push(o) : () => {}) });
    const { h } = await sixPersonMeeting({ usage, metrics: metrics as never });
    await endAndSettle(h);
    expect(post).toEqual([['stt-async-v6', 24_000]]);
    expect(outcomes).toEqual(['ok']);
  });
});

it('the temp audio lives under DATA_DIR/tmp-audio', () => {
  expect(tempAudioDir('/data')).toBe(join('/data', 'tmp-audio'));
});
