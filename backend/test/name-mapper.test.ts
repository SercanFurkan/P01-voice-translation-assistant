import { describe, expect, it } from 'vitest';
import { proposeSpeakerNames, type NameMapperOptions, type SpeakerInput } from '../src/speakers/name-mapper';

const OPTS: NameMapperOptions = { minShare: 0.6, minOverlapMs: 20_000, offsetMs: 500 };
const auto = (id: string, n: number): SpeakerInput => ({ id, name: `Speaker ${n}`, origin: 'auto' });
const s = (speakerId: string, startS: number, endS: number) => ({ speakerId, startMs: startS * 1000, endMs: endS * 1000 });
/** Page intervals lag the audio by 0.5 s, like the real indicator. */
const p = (name: string, startS: number, endS: number) => ({ name, startMs: startS * 1000 + 500, endMs: endS * 1000 + 500 });

describe('proposeSpeakerNames', () => {
  it('clean two-person meeting: both named', () => {
    const out = proposeSpeakerNames(
      [auto('s1', 1), auto('s2', 2)],
      [s('s1', 0, 30), s('s2', 30, 60), s('s1', 60, 90)],
      [p('Ayşe Yılmaz', 0, 30), p('John Smith', 30, 60), p('Ayşe Yılmaz', 60, 90)],
      OPTS,
    );
    expect(out.map((x) => [x.speakerId, x.name])).toEqual([['s1', 'Ayşe Yılmaz'], ['s2', 'John Smith']]);
    expect(out[0]!.share).toBeCloseTo(1);
  });

  it('overlapping speech: the dominant name still wins when its share is ≥ 60 %', () => {
    const out = proposeSpeakerNames(
      [auto('s1', 1)],
      [s('s1', 0, 40)],
      [p('Ayşe', 0, 40), p('John', 30, 40)], // John talks over the last 10 s
      OPTS,
    );
    expect(out).toEqual([expect.objectContaining({ speakerId: 's1', name: 'Ayşe' })]);
    expect(out[0]!.share).toBeCloseTo(0.8);
  });

  it('no clear winner (below the share threshold) → no name', () => {
    const out = proposeSpeakerNames([auto('s1', 1)], [s('s1', 0, 40)], [p('Ayşe', 0, 20), p('John', 20, 40)], OPTS);
    expect(out).toEqual([]);
  });

  it('speaker with no platform data keeps "Speaker N"', () => {
    const out = proposeSpeakerNames([auto('s1', 1), auto('s2', 2)], [s('s1', 0, 30), s('s2', 30, 60)], [p('Ayşe', 0, 30)], OPTS);
    expect(out.map((x) => x.speakerId)).toEqual(['s1']);
  });

  it('two speakers competing for one name: the higher share wins', () => {
    const out = proposeSpeakerNames(
      [auto('s1', 1), auto('s2', 2)],
      [s('s1', 0, 30), s('s2', 30, 70)],
      [p('Ayşe', 0, 30), p('Ayşe', 30, 55), p('John', 55, 70)], // s1 100 % Ayşe, s2 62.5 % Ayşe
      OPTS,
    );
    expect(out.map((x) => [x.speakerId, x.name])).toEqual([['s1', 'Ayşe']]);
  });

  it('late joiner: named once enough overlap exists', () => {
    const speakers = [auto('s1', 1), auto('s2', 2)];
    const speech = [s('s1', 0, 60), s('s2', 600, 615)];
    const plat = [p('Ayşe', 0, 60), p('Mehmet', 600, 615)];
    expect(proposeSpeakerNames(speakers, speech, plat, OPTS).map((x) => x.name)).toEqual(['Ayşe']); // 15 s < 20 s
    const later = proposeSpeakerNames(speakers, [...speech, s('s2', 700, 710)], [...plat, p('Mehmet', 700, 710)], OPTS);
    expect(later.map((x) => [x.speakerId, x.name])).toEqual([['s1', 'Ayşe'], ['s2', 'Mehmet']]);
  });

  it('manual names are never overwritten; unchanged names are not re-proposed', () => {
    const out = proposeSpeakerNames(
      [{ id: 's1', name: 'Dr. Ayşe', origin: 'manual' }, { id: 's2', name: 'John Smith', origin: 'platform' }],
      [s('s1', 0, 30), s('s2', 30, 60)],
      [p('Ayşe Yılmaz', 0, 30), p('John Smith', 30, 60)],
      OPTS,
    );
    expect(out).toEqual([]);
  });

  it('applies the offset: without it the lagging indicator would blur short turns', () => {
    const speech = [s('s1', 0, 25), s('s2', 25, 50)];
    const plat = [p('A', 0, 25), p('B', 25, 50)];
    const withOffset = proposeSpeakerNames([auto('s1', 1), auto('s2', 2)], speech, plat, OPTS);
    expect(withOffset.map((x) => x.share)).toEqual([1, 1]);
    const noOffset = proposeSpeakerNames([auto('s1', 1), auto('s2', 2)], speech, plat, { ...OPTS, offsetMs: 0 });
    expect(noOffset.find((x) => x.speakerId === 's2')!.share).toBeLessThan(1);
  });

  it('the "You" tile and the mic-dominant speaker get the account user name', () => {
    const viaTile = proposeSpeakerNames([auto('s1', 1)], [s('s1', 0, 30)], [p('You', 0, 30)], { ...OPTS, selfName: 'Sertuğ' });
    expect(viaTile.map((x) => x.name)).toEqual(['Sertuğ']);
    const viaMic = proposeSpeakerNames([auto('s1', 1), auto('s2', 2)], [s('s2', 0, 30)], [p('John', 0, 30)], { ...OPTS, selfName: 'Sertuğ', micSpeakerId: 's1' });
    expect(viaMic.map((x) => [x.speakerId, x.name])).toEqual([['s1', 'Sertuğ'], ['s2', 'John']]);
    const noSelf = proposeSpeakerNames([auto('s1', 1)], [s('s1', 0, 30)], [p('You', 0, 30)], OPTS);
    expect(noSelf).toEqual([]);
  });

  it('same input → same output (order of inputs does not matter)', () => {
    const speakers = [auto('s2', 2), auto('s1', 1)];
    const speech = [s('s2', 30, 60), s('s1', 0, 30)];
    const plat = [p('John', 30, 60), p('Ayşe', 0, 30)];
    const a = proposeSpeakerNames(speakers, speech, plat, OPTS);
    const b = proposeSpeakerNames([...speakers].reverse(), [...speech].reverse(), [...plat].reverse(), OPTS);
    expect(a).toEqual(b);
  });
});
