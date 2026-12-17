import { describe, expect, it } from 'vitest';
import type { ServerMessageV3 } from '@p01/shared';
import { openHarness, tick, type Harness } from './helpers/fakes';
import { SpeakerRegistry } from '../src/speakers/registry';
import { toV2 } from '../src/ws/v2-projection';

const diarized = (over: Parameters<typeof openHarness>[0] = {}) => openHarness({ config: { diarization: true }, ...over });
const names = (h: Harness) => h.session.speakers.list().map((s) => s.displayName);
const say = (h: Harness, text: string, label: string, start = 0) => h.stt.current.final(text, 'en', start, start + 2000, label);

describe('automatic names from self-introductions (session)', () => {
  it('names the speaker, announces it right after the final (hook order) and marks nameSource', async () => {
    const h = await diarized();
    h.sink.clear();
    say(h, "Hi, my name is Hasan.", '1');
    const types = h.sink.messages.map((m: ServerMessageV3) => m.type).filter((t) => t === 'speakers.update' || t === 'transcript.final');
    expect(types).toEqual(['speakers.update', 'transcript.final', 'speakers.update']);
    expect(h.session.speakers.list()[0]).toMatchObject({ displayName: 'Hasan', origin: 'diarization', nameSource: 'self-intro' });
    h.session.dispose();
  });

  it('a manual rename afterwards wins and a later intro never overrides it', async () => {
    const h = await diarized();
    say(h, "I'm Rita.", '1');
    await h.session.renameSpeaker('spk-1', 'Boss');
    say(h, "Hello, I'm Sue Carpenter.", '1', 3000);
    expect(h.session.speakers.get('spk-1')).toMatchObject({ displayName: 'Boss', origin: 'manual' });
    expect(h.session.speakers.get('spk-1')).not.toHaveProperty('nameSource');
    h.session.dispose();
  });

  it('a manual name set first is never overwritten', async () => {
    const h = await diarized();
    say(h, 'Hello there.', '1');
    await h.session.renameSpeaker('spk-1', 'Boss');
    say(h, "Hi, I'm Rita.", '1', 3000);
    expect(names(h)).toEqual(['Boss']);
    h.session.dispose();
  });

  it('conflict: "A / B", max two names, same name is a no-op', async () => {
    const h = await diarized();
    say(h, "Hello, I'm Rita, managing director", '1');
    const rev = h.session.speakers.revision;
    say(h, "Hi, I'm Rita again.", '1', 3000);
    expect(h.session.speakers.revision).toBe(rev);
    say(h, "And I'm Sue Carpenter, the new HR manager.", '1', 6000);
    expect(names(h)).toEqual(['Rita / Sue Carpenter']);
    say(h, "Oh, I'm Julian Geddes.", '1', 9000);
    expect(names(h)).toEqual(['Rita / Sue Carpenter']);
    h.session.dispose();
  });

  it('resets: rename(null) clears nameSource', async () => {
    const h = await diarized();
    say(h, "I'm Rita.", '1');
    await h.session.renameSpeaker('spk-1', null);
    expect(h.session.speakers.get('spk-1')).toMatchObject({ displayName: null });
    expect(h.session.speakers.get('spk-1')).not.toHaveProperty('nameSource');
    h.session.dispose();
  });

  it('flag off or diarization off: nothing happens', async () => {
    const off = await diarized({ env: { AUTO_SPEAKER_NAMES: 'false' } });
    say(off, "Hi, my name is Hasan.", '1');
    expect(names(off)).toEqual([null]);
    const nodiar = await openHarness();
    say(nodiar, "Hi, my name is Hasan.", '1');
    expect(nodiar.session.speakers.list()).toEqual([]);
    off.session.dispose();
    nodiar.session.dispose();
  });

  it('a late-assigned speaker (backfill entry point) is named and resolved through merges', async () => {
    const h = await diarized();
    say(h, 'Hello.', '1');
    say(h, 'Hello too.', '2', 3000);
    await h.session.mergeSpeakers(['spk-2'], 'spk-1');
    expect(h.session.onSegmentSpeakerAssigned({ text: 'Hi, I am Tom.', language: 'en', speakerId: 'spk-2' })).toBe(true);
    expect(h.session.speakers.get('spk-1')).toMatchObject({ displayName: 'Tom', nameSource: 'self-intro' });
    expect(h.session.onSegmentSpeakerAssigned({ text: 'Hi, I am Tom.', language: 'en' })).toBe(false);
    h.session.dispose();
  });

  it('the name is persisted in speakers.json terms and an ended session marks notes stale via revision', async () => {
    const h = await diarized();
    say(h, 'Hello.', '1');
    const before = h.session.speakers.revision;
    say(h, 'My name is Ayse Yilmaz.', '1', 3000);
    expect(h.session.speakers.revision).toBe(before + 1);
    expect(h.session.speakers.toFile().speakers[0]).toMatchObject({ displayName: 'Ayse Yilmaz', nameSource: 'self-intro' });
    h.session.dispose();
  });

  it('v2 clients get no speakers.update', async () => {
    const h = await diarized();
    h.sink.clear();
    say(h, "Hi, my name is Hasan.", '1');
    const update = h.sink.ofType('speakers.update')[0]!;
    expect(toV2(update)).toBeNull();
    h.session.dispose();
  });
});

describe('backfilled first line', () => {
  it('a pending first final "Hi, I\'m Hasan" names the speaker once a later final crosses the threshold', async () => {
    const h = await diarized();
    h.stt.current.final("Hi, I'm Hasan.", 'en', 0, 600, '1');
    expect(h.session.speakers.list()).toEqual([]);
    h.sink.clear();
    h.stt.current.final('Nice to meet you all.', 'en', 700, 2500, '1');
    const updates = h.sink.ofType('speakers.update');
    expect(updates.at(-1)!.speakers[0]).toMatchObject({ displayName: 'Hasan', nameSource: 'self-intro' });
    expect(h.session.speakers.get('spk-1')).toMatchObject({ displayName: 'Hasan' });
    h.session.dispose();
  });
});

describe('SpeakerRegistry.selfIntroName', () => {
  const make = () => {
    const reg = new SpeakerRegistry();
    reg.bindFinal(0, 'a');
    reg.channelSpeaker('me');
    return reg;
  };
  it('never renames channel speakers, platform names or manual names', () => {
    const reg = make();
    expect(reg.selfIntroName('spk-2', 'Hasan')).toBe(false);
    expect(reg.autoName('spk-1', 'FromMeet', 'platform')).toBe(true);
    expect(reg.selfIntroName('spk-1', 'Hasan')).toBe(false);
  });
  it('nameSource survives a file round trip; length cap blocks an over-long conflict', () => {
    const reg = make();
    expect(reg.selfIntroName('spk-1', 'A'.repeat(40))).toBe(true);
    expect(reg.selfIntroName('spk-1', 'B'.repeat(40))).toBe(false);
    const back = SpeakerRegistry.fromFile(JSON.parse(JSON.stringify(reg.toFile())));
    expect(back.get('spk-1')).toMatchObject({ nameSource: 'self-intro' });
  });
  it('merge: a manual name of a source beats the root\'s self-intro name', () => {
    const reg = new SpeakerRegistry();
    reg.bindFinal(0, 'a');
    reg.bindFinal(0, 'b');
    reg.selfIntroName('spk-1', 'Tom');
    reg.rename('spk-2', 'Boss');
    reg.merge(['spk-2'], 'spk-1');
    const root = reg.get('spk-1')!;
    expect(root).toMatchObject({ displayName: 'Boss', origin: 'manual' });
    expect(root).not.toHaveProperty('nameSource');
  });
  it('merge donates an automatic name with its source', () => {
    const reg = new SpeakerRegistry();
    reg.bindFinal(0, 'a');
    reg.bindFinal(0, 'b');
    reg.selfIntroName('spk-2', 'Tom');
    reg.merge(['spk-2'], 'spk-1');
    expect(reg.get('spk-1')).toMatchObject({ displayName: 'Tom', nameSource: 'self-intro' });
  });
});
