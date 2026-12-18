import { describe, expect, it } from 'vitest';
import type { MeetingParticipant, PostDiarizationRequest, PostDiarizationResult, PostDiarizationToken, PostDiarizer } from '@p01/shared';
import type { Logger } from '../src/log';
import { PAGE_QUIET_MS } from '../src/session/session';
import { openHarness, tick, type Harness } from './helpers/fakes';

const ENV = { DIARIZATION: 'true' };

async function open(over: Partial<Parameters<typeof openHarness>[0]> = {}): Promise<Harness> {
  return openHarness({ env: ENV, config: { diarization: true, sourceLanguage: 'en', targetLanguage: 'tr' }, ...over });
}

const roster = (h: Harness, list: Array<Partial<MeetingParticipant> & { pid: string }>, at = 0) =>
  h.session.onMeetingParticipants({ type: 'meeting.participants', platform: 'meet', at, participants: list.map((p) => ({ name: '', isSelf: false, ...p })) });
const speaking = (h: Harness, pid: string, from: number, to: number | null) =>
  h.session.onMeetingSpeaking({
    type: 'meeting.speaking',
    platform: 'meet',
    events: [{ pid, speaking: true, at: from }, ...(to !== null ? [{ pid, speaking: false, at: to }] : [])],
  });
/** Final on the session timeline. */
const final = (h: Harness, text: string, startMs: number, endMs: number, label = '1') => h.stt.current.final(text, 'en', startMs, endMs, label);
const last = (h: Harness) => h.session.segments.at(-1)!;
/** Advance the session audio clock to `ms` (silence). */
const advanceTo = (h: Harness, ms: number) => {
  const now = h.session.audioMsReceived;
  if (ms > now) h.session.writeAudio(new Uint8Array(Math.round(ms - now) * 32));
};
const speaker = (h: Harness, id: string | undefined) => h.session.speakers.get(id!)!;

async function endAndSettle(h: Harness): Promise<void> {
  const ending = h.session.end('user');
  for (let i = 0; i < 20; i++) {
    for (const c of h.translator.calls.splice(0)) c.succeed();
    await tick();
  }
  await ending;
  await h.session.settled();
}

describe('meeting platform speakers (session, §16.5)', () => {
  it('one participant speaking: the segment gets a platform speaker with the page name, announced first', async () => {
    const h = await open();
    roster(h, [{ pid: 'p1', name: 'Ayşe' }]);
    speaking(h, 'p1', 500, 2500); // shifted back by 500 ms: 0..2000
    h.sink.clear();
    final(h, 'We ship on Friday.', 0, 2000);
    expect(speaker(h, last(h).speakerId)).toMatchObject({ displayName: 'Ayşe', origin: 'platform' });
    expect(h.sink.types.filter((t) => t === 'speakers.update' || t === 'transcript.final')).toEqual(['speakers.update', 'transcript.final']);
    // No diarization speaker was created for the label.
    expect(h.session.speakers.list()).toHaveLength(1);
    h.session.dispose();
  });

  it('two people at once or too little coverage: falls back to the diarization speaker', async () => {
    const h = await open();
    roster(h, [{ pid: 'p1', name: 'Ayşe' }, { pid: 'p2', name: 'Bob' }]);
    speaking(h, 'p1', 500, 2500);
    speaking(h, 'p2', 500, 2500);
    final(h, 'Both talk.', 0, 2000, '1');
    expect(speaker(h, last(h).speakerId)).toMatchObject({ origin: 'diarization', displayName: null });
    speaking(h, 'p1', 2500, 3200); // 700 of 2000 ms
    final(h, 'Mostly nobody on the page.', 2000, 4000, '1');
    expect(speaker(h, last(h).speakerId).origin).toBe('diarization');
    h.session.dispose();
  });

  it('the own tile gets the account name and the local-user flag; without an account name it stays unnamed', async () => {
    const h = await open();
    h.session.ownerName = 'Hasan';
    roster(h, [{ pid: 'me', name: 'You', isSelf: true }]);
    speaking(h, 'me', 500, 2500);
    final(h, 'Hello from me.', 0, 2000);
    expect(speaker(h, last(h).speakerId)).toMatchObject({ displayName: 'Hasan', origin: 'platform', isLocalUser: true });
    h.session.dispose();

    const anon = await open();
    roster(anon, [{ pid: 'me', name: 'You', isSelf: true }]);
    speaking(anon, 'me', 500, 2500);
    final(anon, 'Hello.', 0, 2000);
    expect(speaker(anon, last(anon).speakerId)).toMatchObject({ displayName: null, origin: 'platform', isLocalUser: true });
    anon.session.dispose();
  });

  it('SPEAKER_NAME_OFFSET_MS: the indicator lag is taken into account', async () => {
    for (const [offset, expected] of [['500', 'platform'], ['0', 'diarization']] as const) {
      const h = await open({ env: { ...ENV, SPEAKER_NAME_OFFSET_MS: offset } });
      roster(h, [{ pid: 'p1', name: 'Ayşe' }]);
      speaking(h, 'p1', 1100, 2600); // offset 500 -> 600..2100 = 70 %; offset 0 -> 1100..2000 = 45 %
      final(h, 'A line.', 0, 2000);
      expect(speaker(h, last(h).speakerId).origin).toBe(expected);
      h.session.dispose();
    }
  });

  it('page renames follow the speaker, a manual name always wins, a reset returns to the page name', async () => {
    const h = await open();
    roster(h, [{ pid: 'p1', name: 'Ana' }]);
    speaking(h, 'p1', 500, 2500);
    final(h, 'Hi.', 0, 2000);
    const id = last(h).speakerId!;
    h.sink.clear();
    roster(h, [{ pid: 'p1', name: 'Ana Bell' }]);
    expect(speaker(h, id).displayName).toBe('Ana Bell');
    expect(h.sink.types).toEqual(['speakers.update']);
    await h.session.renameSpeaker(id, 'Boss');
    roster(h, [{ pid: 'p1', name: 'Ana Clark' }]);
    expect(speaker(h, id)).toMatchObject({ displayName: 'Boss', origin: 'manual' });
    await h.session.renameSpeaker(id, null);
    expect(speaker(h, id)).toMatchObject({ displayName: 'Ana Clark', origin: 'platform' });
    h.session.dispose();
  });

  it('own tile with a localized label ("Me") is still self: account name and local-user flag', async () => {
    const h = await open();
    h.session.ownerName = 'Hasan';
    roster(h, [{ pid: 'me', name: 'Me', isSelf: true }]);
    speaking(h, 'me', 500, 2500);
    final(h, 'Hello from me.', 0, 2000);
    expect(speaker(h, last(h).speakerId)).toMatchObject({ displayName: 'Hasan', isLocalUser: true });
    h.session.dispose();
  });

  it('edges stamped more than 5 s ahead of the received audio are dropped (review: clock drift)', async () => {
    const h = await open();
    h.session.writeAudio(new Uint8Array(32 * 10_000));
    roster(h, [{ pid: 'p1', name: 'Ayse' }], 9000);
    h.session.onMeetingSpeaking({
      type: 'meeting.speaking',
      platform: 'meet',
      events: [{ pid: 'p1', speaking: true, at: 15_001 }, { pid: 'p1', speaking: true, at: 15_000 }],
    });
    expect(h.session.platform.openCount).toBe(1);
    expect(h.session.platform.horizon).toBe(15_000);
    // A far-future stop is clamped to the audio clock (review M2): the interval closes, the horizon stays.
    h.session.onMeetingSpeaking({ type: 'meeting.speaking', platform: 'meet', events: [{ pid: 'p1', speaking: false, at: 900_000 }] });
    expect(h.session.platform.openCount).toBe(0);
    expect(h.session.platform.horizon).toBe(15_000);
    // A far-future start is dropped.
    h.session.onMeetingSpeaking({ type: 'meeting.speaking', platform: 'meet', events: [{ pid: 'p1', speaking: true, at: 900_000 }] });
    expect(h.session.platform.openCount).toBe(0);
    // A clamped roster never moves the horizon (review M1).
    roster(h, [{ pid: 'p1', name: 'Ayse' }], 900_000);
    expect(h.session.platform.horizon).toBe(15_000);
    h.session.dispose();
  });

  it('turn change: Bob\'s short line right after Ali is not given to Ali while the stop edge is late', async () => {
    const h = await open();
    roster(h, [{ pid: 'ali', name: 'Ali' }, { pid: 'bob', name: 'Bob' }]);
    speaking(h, 'ali', 500, null); // still "open": its stop edge is late
    h.session.writeAudio(new Uint8Array(32 * 7000));
    final(h, 'Ali talking.', 0, 4000);
    expect(speaker(h, last(h).speakerId).displayName).toBe('Ali');
    final(h, 'Bob here.', 5000, 6000, '2');
    const bobLine = last(h);
    if (bobLine.speakerId !== undefined) expect(speaker(h, bobLine.speakerId).displayName).not.toBe('Ali');
    // The late edges arrive: the waiting segment moves to Bob.
    h.session.onMeetingSpeaking({
      type: 'meeting.speaking',
      platform: 'meet',
      events: [{ pid: 'ali', speaking: false, at: 4900 }, { pid: 'bob', speaking: true, at: 4900 }, { pid: 'bob', speaking: false, at: 6900 }],
    });
    expect(speaker(h, bobLine.speakerId).displayName).toBe('Bob');
    h.session.dispose();
  });

  it('late join: before the participant appears diarization decides, afterwards the page', async () => {
    const h = await open();
    final(h, 'Early words.', 0, 2000, '1');
    expect(speaker(h, last(h).speakerId).origin).toBe('diarization');
    roster(h, [{ pid: 'late', name: 'Cem' }], 2500);
    speaking(h, 'late', 3000, 5000);
    final(h, 'I just joined.', 2500, 4500, '2');
    expect(speaker(h, last(h).speakerId)).toMatchObject({ displayName: 'Cem', origin: 'platform' });
    h.session.dispose();
  });

  it('fail-safe: without meeting messages segments and speakers are exactly as before', async () => {
    const run = async (withEmptyRoster: boolean) => {
      const h = await open();
      if (withEmptyRoster) roster(h, []);
      final(h, 'One.', 0, 2000, '1');
      final(h, 'Two.', 2000, 4000, '2');
      final(h, 'Three.', 4000, 6000, '1');
      const out = { segments: h.session.segments.map((s) => [s.text, s.speakerId]), speakers: h.session.speakers.list() };
      h.session.dispose();
      return out;
    };
    const plain = await run(false);
    expect(plain.speakers.every((s) => s.origin === 'diarization')).toBe(true);
    expect(await run(true)).toEqual(plain);
  });

  it('name mapper: diarization speakers the page did not cover get the page name live; at the end they join the participant', async () => {
    const h = await open({ env: { ...ENV, SPEAKER_NAME_MIN_OVERLAP_MS: '1000' } });
    roster(h, [{ pid: 'p1', name: 'Ayşe' }]);
    // One clear line makes the participant's speaker ...
    speaking(h, 'p1', 500, 2500);
    final(h, 'Clear line.', 0, 2000, '1');
    const platformId = last(h).speakerId!;
    // ... ten more lines are only half covered (below 60 %), so diarization keeps them.
    for (let i = 1; i <= 10; i++) {
      const start = i * 2000;
      speaking(h, 'p1', start + 500, start + 1500);
      advanceTo(h, start + 2000 + 500 + PAGE_QUIET_MS); // the page data surely arrived: decided at the final
      final(h, `Line ${i}.`, start, start + 2000, '1');
    }
    const diarId = h.session.segments[1]!.speakerId!;
    expect(diarId).not.toBe(platformId);
    expect(speaker(h, diarId)).toMatchObject({ displayName: 'Ayşe', origin: 'platform' }); // named live, not merged
    expect(speaker(h, diarId).mergedInto).toBeNull();
    await h.session.renameSpeaker(platformId, 'Boss'); // the join goes by the page name, a manual name stays
    await endAndSettle(h);
    expect(speaker(h, diarId).mergedInto).toBe(platformId);
    expect(speaker(h, platformId)).toMatchObject({ displayName: 'Boss', origin: 'manual' });
    expect(speaker(h, platformId).mergedInto).toBeNull();
    expect(h.notes.calls[0]!.speakers?.map((s) => s.id)).toEqual([platformId]);
  });

  it('post-meeting pass: platform segments stay, a cluster that is a participant joins that speaker, never the reverse', async () => {
    class FakePostDiarizer implements PostDiarizer {
      readonly provider = 'fake';
      readonly model = 'stt-async-v6';
      tokens: PostDiarizationToken[] = [];
      async diarize(request: PostDiarizationRequest): Promise<PostDiarizationResult> {
        return { tokens: this.tokens, audioMs: request.audioMs };
      }
    }
    const diarizer = new FakePostDiarizer();
    const h = await open({ postDiarizer: diarizer });
    h.session.writeAudio(new Uint8Array(16_000 * 32)); // the page data of every line is complete at its final
    roster(h, [{ pid: 'p1', name: 'Ayşe' }]);
    speaking(h, 'p1', 500, 4500);
    final(h, 'Platform line.', 0, 4000, '1'); // -> Ayşe (platform)
    final(h, 'Her line without page signal.', 4000, 8000, '1'); // -> diarization "Speaker 2"
    final(h, 'Someone else.', 8000, 12000, '2'); // -> diarization "Speaker 3"
    const [ayse, d1, d2] = h.session.segments.map((s) => s.speakerId!);
    expect(speaker(h, ayse).origin).toBe('platform');
    diarizer.tokens = [
      { startMs: 100, endMs: 3900, speaker: 'A' },
      { startMs: 4100, endMs: 7900, speaker: 'A' },
      { startMs: 8100, endMs: 11900, speaker: 'B' },
    ];
    await endAndSettle(h);
    expect(h.session.segments.map((s) => h.session.speakers.root(s.speakerId!))).toEqual([ayse, ayse, d2]);
    expect(speaker(h, ayse)).toMatchObject({ displayName: 'Ayşe', mergedInto: null });
    expect(speaker(h, d1).mergedInto).toBe(ayse);
  });

  it('names are never logged (any level)', async () => {
    const lines: string[] = [];
    const log: Logger = {
      debug: (m, f) => void lines.push(m + JSON.stringify(f ?? {})),
      info: (m, f) => void lines.push(m + JSON.stringify(f ?? {})),
      warn: (m, f) => void lines.push(m + JSON.stringify(f ?? {})),
      error: (m, f) => void lines.push(m + JSON.stringify(f ?? {})),
      child: () => log,
    };
    const h = await open({ log, env: { ...ENV, SPEAKER_NAME_MIN_OVERLAP_MS: '0' } });
    h.session.ownerName = 'Hasanov';
    roster(h, [{ pid: 'p1', name: 'Zeynepova' }, { pid: 'me', name: 'You', isSelf: true }]);
    speaking(h, 'p1', 500, 2500);
    final(h, 'Hi.', 0, 2000);
    speaking(h, 'me', 2500, 4500);
    final(h, 'Hello.', 2000, 4000);
    roster(h, [{ pid: 'p1', name: 'Zeynepova K' }]);
    await endAndSettle(h);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join('\n')).not.toMatch(/Zeynepova|Hasanov/);
  });

  it('monologue: a short sentence with no new edges goes to the speaking participant once the page-quiet horizon passes (review I1)', async () => {
    const h = await open();
    roster(h, [{ pid: 'ali', name: 'Ali' }]);
    speaking(h, 'ali', 500, null); // speaking since 0.5 s, no further edges
    advanceTo(h, 11_500);
    h.sink.clear();
    final(h, 'Yes, okay.', 9500, 11_000);
    const line = last(h);
    // Not decided yet: no speaker was created from the label, the line has no speaker for now.
    expect(line.speakerId).toBeUndefined();
    expect(h.session.speakers.list()).toEqual([]);
    advanceTo(h, 14_500); // 11 500 (page-time end) ≤ horizon 11 500 + 300
    expect(speaker(h, line.speakerId)).toMatchObject({ displayName: 'Ali', origin: 'platform' });
    expect(h.session.speakers.list()).toHaveLength(1);
    // Announced first, then the line is re-sent to v3 sockets only.
    const types = h.sink.types.filter((t) => t === 'speakers.update' || t === 'transcript.final');
    expect(types).toEqual(['transcript.final', 'speakers.update', 'transcript.final']);
    const resent = h.sink.messages.findLastIndex((m) => m.type === 'transcript.final');
    expect(h.sink.v3Only.has(resent)).toBe(true);
    h.session.dispose();
  });

  it('one participant talking all meeting: no ghost diarization speaker, one speakers.update (review I2)', async () => {
    const h = await open();
    roster(h, [{ pid: 'ali', name: 'Ali' }]);
    speaking(h, 'ali', 500, null);
    h.sink.clear();
    for (let i = 0; i < 12; i++) {
      const start = i * 2000;
      advanceTo(h, start + 2000 + 1000); // each final arrives ~1 s after its end
      final(h, `Line ${i}.`, start, start + 2000, '1');
    }
    await endAndSettle(h);
    const ids = h.session.speakers.list();
    expect(ids).toHaveLength(1);
    expect(ids[0]).toMatchObject({ displayName: 'Ali', origin: 'platform' });
    expect(new Set(h.session.segments.map((s) => s.speakerId))).toEqual(new Set([ids[0]!.id]));
    expect(h.sink.types.filter((t) => t === 'speakers.update').length).toBeLessThanOrEqual(2);
  });

  it('own tile with mic + tab and diarization: isLocalUser stays on the participant speaker, no second "Hasan" (review I2)', async () => {
    const h = await open({ env: { ...ENV, SPEAKER_NAME_MIN_OVERLAP_MS: '0' } });
    (h.session.config as { audioSources: Array<'mic' | 'tab'> }).audioSources = ['mic', 'tab'];
    h.session.ownerName = 'Hasan';
    roster(h, [{ pid: 'me', name: 'You', isSelf: true }]);
    speaking(h, 'me', 500, null);
    h.sink.clear();
    for (let i = 0; i < 12; i++) {
      const start = i * 2000;
      advanceTo(h, start + 2000 + 1000);
      h.session.addLevels({ fromMs: start, frameMs: 100, mic: Array(20).fill(-20), tab: Array(20).fill(-80) });
      final(h, `My line ${i}.`, start, start + 2000, '1');
    }
    advanceTo(h, 30_000);
    const updates = h.sink.ofType('speakers.update');
    expect(updates.length).toBeLessThanOrEqual(2); // not one per final
    const list = h.session.speakers.list();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ displayName: 'Hasan', origin: 'platform', isLocalUser: true });
    for (const u of updates) expect(u.speakers.filter((s) => s.isLocalUser === true).map((s) => s.id)).toEqual([list[0]!.id]);
    expect(new Set(h.session.segments.map((s) => s.speakerId))).toEqual(new Set([list[0]!.id]));
    h.session.dispose();
  });

  it('a waiting line that the page names nobody for binds its diarization speaker only at its deadline', async () => {
    const h = await open();
    roster(h, [{ pid: 'ali', name: 'Ali' }]);
    advanceTo(h, 2500);
    h.sink.clear();
    final(h, 'Someone off the page.', 0, 2000, '1');
    const line = last(h);
    expect(line.speakerId).toBeUndefined();
    expect(h.session.speakers.list()).toEqual([]);
    advanceTo(h, 5000); // horizon 2000: decided "nobody", but a late edge may still name someone
    expect(line.speakerId).toBeUndefined();
    advanceTo(h, 2000 + 500 + PAGE_QUIET_MS); // deadline: the page data surely arrived
    expect(speaker(h, line.speakerId)).toMatchObject({ origin: 'diarization' });
    expect(h.sink.types.filter((t) => t === 'speakers.update' || t === 'transcript.final')).toEqual(['transcript.final', 'speakers.update', 'transcript.final']);
    h.session.dispose();
  });

  it('a waiting line is decided at the end of the meeting', async () => {
    const h = await open();
    roster(h, [{ pid: 'ali', name: 'Ali' }]);
    speaking(h, 'ali', 500, null);
    advanceTo(h, 3000);
    final(h, 'Last words.', 500, 2500, '1');
    expect(last(h).speakerId).toBeUndefined();
    await endAndSettle(h);
    expect(speaker(h, h.session.segments[0]!.speakerId)).toMatchObject({ displayName: 'Ali', origin: 'platform' });
  });

  it('manual names win: a renamed diarization speaker keeps its name, a renamed participant speaker too (review I2)', async () => {
    const h = await open();
    roster(h, [{ pid: 'ali', name: 'Ali' }, { pid: 'bob', name: 'Bob' }]);
    // A line nobody on the page covers: diarization speaker for label 1, which the user renames.
    advanceTo(h, 2000 + 500 + PAGE_QUIET_MS);
    final(h, 'Off the page.', 0, 2000, '1');
    const diar = last(h).speakerId!;
    expect(speaker(h, diar).origin).toBe('diarization');
    await h.session.renameSpeaker(diar, 'Hasan');
    // Ali talks; his lines carry label 1 too (voice separation confused them).
    speaking(h, 'ali', 6000, null);
    for (let i = 0; i < 4; i++) {
      const start = 6000 + i * 2000;
      advanceTo(h, start + 3000);
      final(h, `Ali ${i}.`, start, start + 2000, '1');
    }
    advanceTo(h, 30_000);
    const ali = h.session.segments.at(-1)!.speakerId!;
    expect(speaker(h, ali)).toMatchObject({ displayName: 'Ali', origin: 'platform' });
    await h.session.renameSpeaker(ali, 'Boss');
    speaking(h, 'ali', 31_000, null);
    advanceTo(h, 34_000);
    final(h, 'Ali again.', 31_000, 33_000, '1');
    advanceTo(h, 40_000);
    expect(last(h).speakerId).toBe(ali);
    expect(speaker(h, ali)).toMatchObject({ displayName: 'Boss', origin: 'manual' });
    expect(speaker(h, diar)).toMatchObject({ displayName: 'Hasan', origin: 'manual' });
    expect(h.session.segments[0]!.speakerId).toBe(diar);
    expect(h.session.speakers.list()).toHaveLength(2); // no extra speaker
    h.session.dispose();
  });

  it('a participant who leaves while their sentence waits still gets it (review I3)', async () => {
    const h = await open();
    roster(h, [{ pid: 'ali', name: 'Ali' }, { pid: 'bob', name: 'Bob' }]);
    speaking(h, 'ali', 500, null);
    advanceTo(h, 4000);
    final(h, 'Bye everyone.', 1000, 3500, '1');
    const line = last(h);
    expect(line.speakerId).toBeUndefined();
    roster(h, [{ pid: 'bob', name: 'Bob' }], 4100); // Ali leaves: interval closed at 4100
    advanceTo(h, 8000);
    expect(speaker(h, line.speakerId)).toMatchObject({ displayName: 'Ali', origin: 'platform' });
    h.session.dispose();
  });

  it('own tile without an account name takes a real page name; a self label stays unnamed (review M4)', async () => {
    const h = await open();
    roster(h, [{ pid: 'me', name: 'Hasan Engin', isSelf: true }]);
    speaking(h, 'me', 500, 2500);
    final(h, 'Hello.', 0, 2000);
    expect(speaker(h, last(h).speakerId)).toMatchObject({ displayName: 'Hasan Engin', isLocalUser: true });
    h.session.dispose();
  });

  it('meeting messages after the end are ignored', async () => {
    const h = await open();
    final(h, 'Hi.', 0, 2000);
    await endAndSettle(h);
    roster(h, [{ pid: 'p1', name: 'Ayşe' }]);
    expect(h.session.platform.hasData).toBe(false);
  });
});
