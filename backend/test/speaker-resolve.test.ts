import { describe, expect, it } from 'vitest';
import type { Speaker } from '@p01/shared';
import { activeSpeakers, speakerIndex } from '../src/speakers/resolve';

const spk = (n: number, over: Partial<Speaker> = {}): Speaker => ({
  id: `spk-${n}`,
  ordinal: n,
  label: `Speaker ${n}`,
  displayName: null,
  origin: 'diarization',
  mergedInto: null,
  ...over,
});

describe('speakerIndex', () => {
  const speakers = [spk(1, { displayName: 'Ayşe', origin: 'manual' }), spk(2, { mergedInto: 'spk-1' }), spk(3)];
  const index = speakerIndex(speakers);

  it('root resolves one hop and returns the id itself for roots', () => {
    expect(index.root('spk-1')).toBe('spk-1');
    expect(index.root('spk-2')).toBe('spk-1');
    expect(index.root('spk-3')).toBe('spk-3');
  });

  it('name is the root displayName, else the root label (a merged speaker shows its target)', () => {
    expect(index.name('spk-1')).toBe('Ayşe');
    expect(index.name('spk-2')).toBe('Ayşe');
    expect(index.name('spk-3')).toBe('Speaker 3');
  });

  it('get returns the exact speaker without resolving', () => {
    expect(index.get('spk-2')).toBe(speakers[1]);
    expect(index.rootSpeaker('spk-2')).toBe(speakers[0]);
  });

  it('unknown ids give undefined everywhere', () => {
    expect(index.get('spk-9')).toBeUndefined();
    expect(index.root('spk-9')).toBeUndefined();
    expect(index.name('spk-9')).toBeUndefined();
    expect(index.rootSpeaker('spk-9')).toBeUndefined();
  });

  it('a dangling mergedInto stands for itself, a cyclic corrupt list terminates', () => {
    const dangling = speakerIndex([spk(1, { mergedInto: 'spk-7' })]);
    expect(dangling.root('spk-1')).toBe('spk-1');
    const cyclic = speakerIndex([spk(1, { mergedInto: 'spk-2' }), spk(2, { mergedInto: 'spk-1' })]);
    expect(['spk-1', 'spk-2']).toContain(cyclic.root('spk-1'));
  });

  it('an empty list resolves nothing', () => {
    expect(speakerIndex([]).root('spk-1')).toBeUndefined();
  });
});

describe('activeSpeakers', () => {
  const speakers = [spk(1), spk(2, { mergedInto: 'spk-1' }), spk(3), spk(4)];

  it('returns roots referenced by at least one segment, in ordinal order', () => {
    const segments = [{ speakerId: 'spk-3' }, { speakerId: 'spk-2' }, {}, { speakerId: 'spk-3' }];
    expect(activeSpeakers(speakers, segments).map((s) => s.id)).toEqual(['spk-1', 'spk-3']);
  });

  it('a merged speaker alone makes its root active, never itself', () => {
    expect(activeSpeakers(speakers, [{ speakerId: 'spk-2' }]).map((s) => s.id)).toEqual(['spk-1']);
  });

  it('ignores unknown ids and segments without a speaker', () => {
    expect(activeSpeakers(speakers, [{ speakerId: 'spk-99' }, {}])).toEqual([]);
    expect(activeSpeakers([], [{ speakerId: 'spk-1' }])).toEqual([]);
    expect(activeSpeakers(speakers, [])).toEqual([]);
  });

  it('sorts by ordinal even if the input list is not sorted, and does not mutate it', () => {
    const shuffled = [spk(3), spk(1)];
    const copy = [...shuffled];
    expect(activeSpeakers(shuffled, [{ speakerId: 'spk-3' }, { speakerId: 'spk-1' }]).map((s) => s.id)).toEqual(['spk-1', 'spk-3']);
    expect(shuffled).toEqual(copy);
  });
});
