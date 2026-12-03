import { describe, expect, it, vi } from 'vitest';
import {
  EMPTY_SPEAKER_INDEX,
  SPEAKER_COLOR_COUNT,
  buildSpeakerIndex,
  checkSpeakerName,
  ownerLabel,
  speakerNames,
} from '../src/speakers/speaker-index';
import { protocolVersionFor } from '../src/state/use-meeting';
import { configResponse, speaker } from './fixtures';

describe('buildSpeakerIndex', () => {
  it('names a speaker "Speaker N" until someone renames it', () => {
    const index = buildSpeakerIndex([speaker(1), speaker(2, { displayName: 'Ayşe' })]);
    expect(index.name('spk-1')).toBe('Speaker 1');
    expect(index.name('spk-2')).toBe('Ayşe');
    expect(index.resolve('spk-2')?.named).toBe(true);
    expect(index.resolve('spk-1')?.named).toBe(false);
  });

  it('keeps the server label of channel speakers (Me, Others)', () => {
    const index = buildSpeakerIndex([
      speaker(1, { label: 'Me', origin: 'channel', isLocalUser: true }),
      speaker(2, { label: 'Others', origin: 'channel' }),
    ]);
    expect(index.name('spk-1')).toBe('Me');
    expect(index.name('spk-2')).toBe('Others');
    expect(index.resolve('spk-1')?.isLocalUser).toBe(true);
  });

  it('resolves merged speakers to their root, including a chain', () => {
    const index = buildSpeakerIndex([
      speaker(1, { mergedInto: 'spk-2' }),
      speaker(2, { mergedInto: 'spk-3' }), // a chain the server should have flattened: still resolved
      speaker(3, { displayName: 'Mehmet' }),
    ]);
    expect(index.resolve('spk-1')?.id).toBe('spk-3');
    expect(index.name('spk-1')).toBe('Mehmet');
    expect(index.name('spk-2')).toBe('Mehmet');
    expect(index.roots.map((s) => s.id)).toEqual(['spk-3']);
  });

  it('survives a broken cycle and a dangling mergedInto', () => {
    const cycle = buildSpeakerIndex([speaker(1, { mergedInto: 'spk-2' }), speaker(2, { mergedInto: 'spk-1' })]);
    expect(() => cycle.resolve('spk-1')).not.toThrow();
    const dangling = buildSpeakerIndex([speaker(1, { mergedInto: 'spk-9' })]);
    expect(dangling.resolve('spk-1')?.id).toBe('spk-1');
  });

  it('returns null for an unknown or missing id', () => {
    const index = buildSpeakerIndex([speaker(1)]);
    expect(index.resolve('spk-5')).toBeNull();
    expect(index.resolve(undefined)).toBeNull();
    expect(index.name(null)).toBeNull();
    expect(EMPTY_SPEAKER_INDEX.resolve('spk-1')).toBeNull();
  });

  it('gives stable colours: by ordinal, shared with the merge target, wrapping after the palette', () => {
    const index = buildSpeakerIndex([
      speaker(1),
      speaker(2, { mergedInto: 'spk-1' }),
      speaker(SPEAKER_COLOR_COUNT + 1),
      speaker(3),
    ]);
    expect(index.resolve('spk-1')?.colorIndex).toBe(1);
    expect(index.resolve('spk-2')?.colorIndex).toBe(1);
    expect(index.resolve(`spk-${SPEAKER_COLOR_COUNT + 1}`)?.colorIndex).toBe(1);
    expect(index.resolve('spk-3')?.colorIndex).toBe(3);
    // renaming never moves the colour
    const renamed = buildSpeakerIndex([speaker(3, { displayName: 'X' })]);
    expect(renamed.resolve('spk-3')?.colorIndex).toBe(3);
  });

  it('reuses unchanged speaker objects so memoised rows skip re-rendering', () => {
    const first = buildSpeakerIndex([speaker(1), speaker(2)]);
    const second = buildSpeakerIndex([speaker(1), speaker(2, { displayName: 'Ayşe' }), speaker(3)], first);
    expect(second.resolve('spk-1')).toBe(first.resolve('spk-1'));
    expect(second.resolve('spk-2')).not.toBe(first.resolve('spk-2'));
    const same = buildSpeakerIndex([speaker(1), speaker(2)], first);
    expect(same.roots).toBe(first.roots);
  });

  it('ignores a whitespace-only display name', () => {
    expect(buildSpeakerIndex([speaker(1, { displayName: '   ' })]).name('spk-1')).toBe('Speaker 1');
  });
});

describe('checkSpeakerName', () => {
  it('trims and accepts 1 to 60 characters', () => {
    expect(checkSpeakerName('  Ayşe  ')).toEqual({ ok: true, value: 'Ayşe' });
    expect(checkSpeakerName('a')).toEqual({ ok: true, value: 'a' });
    expect(checkSpeakerName('x'.repeat(60))).toEqual({ ok: true, value: 'x'.repeat(60) });
  });

  it('refuses 61 characters, counting code points (an emoji is one)', () => {
    expect(checkSpeakerName('x'.repeat(61))).toEqual({ ok: false, error: 'too-long' });
    expect(checkSpeakerName('😀'.repeat(60)).ok).toBe(true);
    expect(checkSpeakerName('😀'.repeat(61)).ok).toBe(false);
  });

  it('empty (or blanks) resets to the automatic name', () => {
    expect(checkSpeakerName('')).toEqual({ ok: true, value: null });
    expect(checkSpeakerName('   ')).toEqual({ ok: true, value: null });
  });

  it('refuses bidi control characters', () => {
    expect(checkSpeakerName('Ay\u202Eşe')).toEqual({ ok: false, error: 'bad-chars' });
  });

  it('refuses control characters anywhere in the name', () => {
    expect(checkSpeakerName('Ay\u0000se')).toEqual({ ok: false, error: 'bad-chars' });
    expect(checkSpeakerName('Ay\u0007se')).toEqual({ ok: false, error: 'bad-chars' });
    expect(checkSpeakerName('Ay\tse')).toEqual({ ok: false, error: 'bad-chars' });
  });

  it('refuses names without a single visible character', () => {
    expect(checkSpeakerName('\u200B')).toEqual({ ok: false, error: 'bad-chars' }); // zero width space
    expect(checkSpeakerName('\u200B\u200D\u2060')).toEqual({ ok: false, error: 'bad-chars' });
    expect(checkSpeakerName('\u00A0\u2003')).toEqual({ ok: true, value: null }); // only spaces: trimmed, a reset
    expect(checkSpeakerName('A\u200Bb')).toEqual({ ok: true, value: 'A\u200Bb' });
    expect(checkSpeakerName('7')).toEqual({ ok: true, value: '7' });
    expect(checkSpeakerName('-')).toEqual({ ok: true, value: '-' });
    expect(checkSpeakerName('\u{1F600}')).toEqual({ ok: true, value: '\u{1F600}' });
  });
});

describe('buildSpeakerIndex: no retention of earlier indexes', () => {
  it('the built index never reads `previous` again after construction', () => {
    const first = buildSpeakerIndex([speaker(1), speaker(2)]);
    let rootsReads = 0;
    const resolve = vi.fn(first.resolve);
    const previous = {
      get roots() {
        rootsReads++;
        return first.roots;
      },
      resolve,
      name: first.name,
    };
    const next = buildSpeakerIndex([speaker(1), speaker(2, { mergedInto: 'spk-1' })], previous);
    const readsAtBuild = rootsReads;
    expect(resolve).not.toHaveBeenCalled(); // build copies what it needs from `previous.roots` only
    next.resolve('spk-1');
    next.resolve('spk-2');
    next.name('spk-2');
    expect(rootsReads).toBe(readsAtBuild);
    expect(resolve).not.toHaveBeenCalled();
    // unchanged speakers still keep object identity
    expect(next.resolve('spk-1')).toBe(first.resolve('spk-1'));
  });
});

describe('notes helpers', () => {
  const index = buildSpeakerIndex([
    speaker(1, { displayName: 'Ayşe' }),
    speaker(2, { mergedInto: 'spk-1' }),
    speaker(3),
  ]);

  it('ownerLabel prefers the current name of ownerSpeakerId and falls back to the text', () => {
    expect(ownerLabel({ owner: 'Speaker 2', ownerSpeakerId: 'spk-2' }, index)).toBe('Ayşe');
    expect(ownerLabel({ owner: 'Mehmet' }, index)).toBe('Mehmet');
    expect(ownerLabel({ owner: 'Mehmet', ownerSpeakerId: 'spk-99' }, index)).toBe('Mehmet');
    expect(ownerLabel({ owner: '  ' }, index)).toBeNull();
    expect(ownerLabel({ owner: null }, index)).toBeNull();
  });

  it('speakerNames lists each person once, even when merged speakers are both named', () => {
    expect(speakerNames(['spk-1', 'spk-2', 'spk-3', 'spk-9'], index)).toEqual(['Ayşe', 'Speaker 3']);
    expect(speakerNames(undefined, index)).toEqual([]);
    expect(speakerNames([], index)).toEqual([]);
  });
});

describe('protocolVersionFor', () => {
  const base = { ...configResponse };
  it('asks for the newest unless /api/config says the server is v2-only', () => {
    expect(protocolVersionFor(null)).toBeUndefined(); // config not loaded yet: ask for v3 and fall back if refused
    expect(protocolVersionFor({ ...base, protocolVersion: 2 })).toBe(2);
    expect(protocolVersionFor({ ...base, protocolVersion: 3, supportedProtocolVersions: [2, 3] })).toBeUndefined();
    expect(protocolVersionFor({ ...base, protocolVersion: 2, supportedProtocolVersions: [2] })).toBe(2);
  });
});
