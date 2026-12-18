import { describe, expect, it, vi } from 'vitest';
import { SpeakerRegistry, type MergeResult } from '../src/speakers/registry';
import { silentLogger } from '../src/log';

/** A registry with `n` diarization speakers (spk-1..spk-n) bound to labels "1".."n" of stream 0. */
function withSpeakers(n: number): SpeakerRegistry {
  const reg = new SpeakerRegistry();
  for (let i = 1; i <= n; i++) reg.bindFinal(0, String(i));
  return reg;
}
const byId = (reg: SpeakerRegistry, id: string) => reg.list().find((s) => s.id === id)!;
const mergeCode = (r: MergeResult) => (r.ok ? 'ok' : r.code);

describe('bindFinal with audio accumulation (MIN_SPEAKER_AUDIO_MS)', () => {
  it('returns null until the label has 1500 ms of final audio, then allocates once', () => {
    const reg = new SpeakerRegistry();
    expect(reg.bindFinal(0, '7', 1000)).toBeNull();
    expect(reg.list()).toEqual([]);
    expect(reg.bindFinal(0, '7', 500)).toEqual({ id: 'spk-1', created: true });
    expect(reg.bindFinal(0, '7', 10)).toEqual({ id: 'spk-1', created: false });
  });

  it('accumulates per stream and per label', () => {
    const reg = new SpeakerRegistry();
    expect(reg.bindFinal(0, '1', 1000)).toBeNull();
    expect(reg.bindFinal(1, '1', 1000)).toBeNull();
    expect(reg.bindFinal(0, '2', 1000)).toBeNull();
    expect(reg.bindFinal(0, '1', 1000)).toEqual({ id: 'spk-1', created: true });
  });
});

describe('bindFinal / lookup', () => {
  it('allocates speakers with ordinal, id and label in allocation order', () => {
    const reg = new SpeakerRegistry();
    expect(reg.bindFinal(0, '1')).toEqual({ id: 'spk-1', created: true });
    expect(reg.bindFinal(0, '2')).toEqual({ id: 'spk-2', created: true });
    expect(reg.list()).toEqual([
      { id: 'spk-1', ordinal: 1, label: 'Speaker 1', displayName: null, origin: 'diarization', mergedInto: null },
      { id: 'spk-2', ordinal: 2, label: 'Speaker 2', displayName: null, origin: 'diarization', mergedInto: null },
    ]);
  });

  it('is stable: the same label in the same stream returns the same speaker without creating', () => {
    const reg = new SpeakerRegistry();
    reg.bindFinal(0, '1');
    expect(reg.bindFinal(0, '1')).toEqual({ id: 'spk-1', created: false });
    expect(reg.list()).toHaveLength(1);
  });

  it('namespaces labels per stream: s0:1 and s1:1 are different speakers', () => {
    const reg = new SpeakerRegistry();
    const a = reg.bindFinal(0, '1')!;
    const b = reg.bindFinal(1, '1')!;
    expect(a.id).not.toBe(b.id);
    expect(b).toEqual({ id: 'spk-2', created: true });
    expect(reg.bindFinal(1, '1')).toEqual({ id: 'spk-2', created: false });
    expect(reg.bindFinal(0, '1')).toEqual({ id: 'spk-1', created: false });
  });

  it('keys cannot collide through colons in the raw label', () => {
    const reg = new SpeakerRegistry();
    const a = reg.bindFinal(1, '1:2')!;
    const b = reg.bindFinal(11, ':2')!;
    expect(a.id).not.toBe(b.id);
  });

  it('lookup never allocates and returns null for unbound labels', () => {
    const reg = new SpeakerRegistry();
    expect(reg.lookup(0, '1')).toBeNull();
    expect(reg.list()).toEqual([]);
    expect(reg.revision).toBe(0);
    reg.bindFinal(0, '1');
    expect(reg.lookup(0, '1')).toBe('spk-1');
    expect(reg.lookup(1, '1')).toBeNull();
    expect(reg.lookup(0, '2')).toBeNull();
    expect(reg.size).toBe(1);
  });

  it('ignores unusable raw labels (empty, too long, not a string)', () => {
    const reg = new SpeakerRegistry();
    expect(reg.bindFinal(0, '')).toBeNull();
    expect(reg.bindFinal(0, 'x'.repeat(65))).toBeNull();
    expect(reg.bindFinal(0, undefined as unknown as string)).toBeNull();
    expect(reg.lookup(0, '')).toBeNull();
    expect(reg.size).toBe(0);
  });

  it('caps the number of speakers: further new labels get null, one warn log, existing labels keep working', () => {
    const log = { ...silentLogger, warn: vi.fn(), child: () => log };
    const reg = new SpeakerRegistry({ maxSpeakers: 3, log });
    for (let i = 1; i <= 3; i++) expect(reg.bindFinal(0, String(i))?.created).toBe(true);
    expect(reg.bindFinal(0, '4')).toBeNull();
    expect(reg.bindFinal(0, '5')).toBeNull();
    expect(reg.bindFinal(0, '2')).toEqual({ id: 'spk-2', created: false });
    expect(reg.size).toBe(3);
    expect(log.warn).toHaveBeenCalledTimes(1);
  });

  it('the default cap is 200', () => {
    const big = new SpeakerRegistry();
    for (let s = 0; s < 200; s++) expect(big.bindFinal(s, '1')?.created).toBe(true);
    expect(big.bindFinal(200, '1')).toBeNull();
  });
});

describe('revision', () => {
  it('increments on every effective change and never on a no-op or a failure', () => {
    const reg = new SpeakerRegistry();
    expect(reg.revision).toBe(0);
    reg.bindFinal(0, '1');
    expect(reg.revision).toBe(1);
    reg.bindFinal(0, '1');
    expect(reg.revision).toBe(1);
    reg.bindFinal(0, '2');
    expect(reg.revision).toBe(2);
    reg.rename('spk-1', 'Ayşe');
    expect(reg.revision).toBe(3);
    reg.rename('spk-1', 'Ayşe');
    expect(reg.revision).toBe(3);
    reg.rename('spk-9', 'Nobody');
    reg.rename('spk-1', '');
    expect(reg.revision).toBe(3);
    reg.merge(['spk-2'], 'spk-1');
    expect(reg.revision).toBe(4);
    reg.merge(['spk-2'], 'spk-1'); // idempotent retry
    expect(reg.revision).toBe(4);
    reg.merge([], 'spk-1');
    expect(reg.revision).toBe(4);
    reg.markLocalUser('spk-1');
    expect(reg.revision).toBe(5);
    reg.markLocalUser('spk-1');
    expect(reg.revision).toBe(5);
  });
});

describe('rename', () => {
  it('a string sets the normalized displayName and origin manual', () => {
    const reg = withSpeakers(1);
    const r = reg.rename('spk-1', '  Ayşe   Yılmaz ');
    expect(r).toMatchObject({ ok: true, changed: true, speaker: { displayName: 'Ayşe Yılmaz', origin: 'manual', label: 'Speaker 1' } });
  });

  it('the same value again is ok but not a change', () => {
    const reg = withSpeakers(1);
    reg.rename('spk-1', 'Ayşe');
    expect(reg.rename('spk-1', ' Ayşe ')).toMatchObject({ ok: true, changed: false });
  });

  it('null resets displayName and returns the origin to baseOrigin (diarization and channel)', () => {
    const reg = withSpeakers(1);
    reg.rename('spk-1', 'Ayşe');
    expect(reg.rename('spk-1', null)).toMatchObject({ ok: true, changed: true, speaker: { displayName: null, origin: 'diarization' } });
    expect(reg.rename('spk-1', null)).toMatchObject({ ok: true, changed: false });

    const me = reg.channelSpeaker('me')!;
    reg.rename(me.id, 'Hasan');
    expect(byId(reg, me.id).origin).toBe('manual');
    reg.rename(me.id, null);
    expect(byId(reg, me.id)).toMatchObject({ displayName: null, origin: 'channel' });
  });

  it('after a reset, automatic naming applies again', () => {
    const reg = withSpeakers(1);
    reg.rename('spk-1', 'Ayşe');
    expect(reg.autoName('spk-1', 'Platform Name', 'platform')).toBe(false);
    reg.rename('spk-1', null);
    expect(reg.autoName('spk-1', 'Platform Name', 'platform')).toBe(true);
    expect(byId(reg, 'spk-1')).toMatchObject({ displayName: 'Platform Name', origin: 'platform' });
  });

  it('errors: unknown speaker, merged speaker, invalid name', () => {
    const reg = withSpeakers(2);
    reg.merge(['spk-2'], 'spk-1');
    expect(reg.rename('spk-9', 'x')).toMatchObject({ ok: false, code: 'not_found' });
    expect(reg.rename('spk-2', 'x')).toMatchObject({ ok: false, code: 'merged' });
    expect(reg.rename('spk-1', '  ')).toMatchObject({ ok: false, code: 'invalid_name' });
    expect(reg.rename('spk-1', 'a\u202Eb')).toMatchObject({ ok: false, code: 'invalid_name' });
    expect(reg.rename('spk-1', 5 as unknown as string)).toMatchObject({ ok: false, code: 'invalid_name' });
    expect(byId(reg, 'spk-1').displayName).toBeNull();
  });
});

describe('autoName', () => {
  it('never overwrites a manual name, in either order', () => {
    const reg = withSpeakers(1);
    reg.rename('spk-1', 'Manual');
    expect(reg.autoName('spk-1', 'Auto', 'platform')).toBe(false);
    expect(reg.autoName('spk-1', 'Auto', 'channel')).toBe(false);
    expect(byId(reg, 'spk-1')).toMatchObject({ displayName: 'Manual', origin: 'manual' });
  });

  it('a rename that arrives after an automatic name wins', () => {
    const reg = withSpeakers(1);
    expect(reg.autoName('spk-1', 'Auto', 'platform')).toBe(true);
    reg.rename('spk-1', 'Manual');
    expect(reg.autoName('spk-1', 'Auto 2', 'platform')).toBe(false);
    expect(byId(reg, 'spk-1').displayName).toBe('Manual');
  });

  it('platform overwrites channel, channel does not overwrite platform, same value is a no-op', () => {
    const reg = withSpeakers(1);
    expect(reg.autoName('spk-1', 'C', 'channel')).toBe(true);
    expect(reg.autoName('spk-1', 'C', 'channel')).toBe(false);
    expect(reg.autoName('spk-1', 'P', 'platform')).toBe(true);
    expect(reg.autoName('spk-1', 'C2', 'channel')).toBe(false);
    expect(byId(reg, 'spk-1')).toMatchObject({ displayName: 'P', origin: 'platform' });
  });

  it('ignores unknown and merged speakers and invalid names', () => {
    const reg = withSpeakers(2);
    reg.merge(['spk-2'], 'spk-1');
    expect(reg.autoName('spk-9', 'X', 'platform')).toBe(false);
    expect(reg.autoName('spk-2', 'X', 'platform')).toBe(false);
    expect(reg.autoName('spk-1', '\u0000', 'platform')).toBe(false);
    expect(reg.autoName('spk-1', 'x'.repeat(61), 'platform')).toBe(false);
  });
});

describe('merge', () => {
  it('merges and keeps chains flat: A->B then B->C gives A->C', () => {
    const reg = withSpeakers(3);
    expect(reg.merge(['spk-1'], 'spk-2')).toMatchObject({ ok: true, changed: true });
    expect(reg.merge(['spk-2'], 'spk-3')).toMatchObject({ ok: true, changed: true });
    expect(reg.list().map((s) => s.mergedInto)).toEqual(['spk-3', 'spk-3', null]);
    expect(reg.root('spk-1')).toBe('spk-3');
  });

  it('merges several at once, de-duplicates `from` and returns the root', () => {
    const reg = withSpeakers(4);
    const r = reg.merge(['spk-2', 'spk-3', 'spk-2'], 'spk-1');
    expect(r).toMatchObject({ ok: true, changed: true, root: { id: 'spk-1' } });
    expect(reg.list().map((s) => s.mergedInto)).toEqual([null, 'spk-1', 'spk-1', null]);
  });

  it('merging into a speaker that is itself merged targets its root', () => {
    const reg = withSpeakers(3);
    reg.merge(['spk-2'], 'spk-1');
    expect(reg.merge(['spk-3'], 'spk-2')).toMatchObject({ ok: true, changed: true, root: { id: 'spk-1' } });
    expect(byId(reg, 'spk-3').mergedInto).toBe('spk-1');
  });

  it('is idempotent: repeating a merge, or merging into the same root through a child, changes nothing', () => {
    const reg = withSpeakers(3);
    reg.merge(['spk-2', 'spk-3'], 'spk-1');
    const rev = reg.revision;
    expect(reg.merge(['spk-2', 'spk-3'], 'spk-1')).toMatchObject({ ok: true, changed: false });
    expect(reg.merge(['spk-3'], 'spk-2')).toMatchObject({ ok: true, changed: false });
    expect(reg.revision).toBe(rev);
  });

  it('a partly applied retry only moves the rest', () => {
    const reg = withSpeakers(3);
    reg.merge(['spk-2'], 'spk-1');
    expect(reg.merge(['spk-2', 'spk-3'], 'spk-1')).toMatchObject({ ok: true, changed: true });
    expect(byId(reg, 'spk-3').mergedInto).toBe('spk-1');
  });

  it('root adopts the first non-null displayName (request order) with its origin, only when it has none', () => {
    const reg = withSpeakers(4);
    reg.rename('spk-2', 'Two');
    reg.autoName('spk-3', 'Three', 'platform');
    reg.merge(['spk-3', 'spk-2'], 'spk-1');
    expect(byId(reg, 'spk-1')).toMatchObject({ displayName: 'Three', origin: 'platform' });

    const reg2 = withSpeakers(3);
    reg2.rename('spk-1', 'Keep');
    reg2.rename('spk-2', 'Other');
    reg2.merge(['spk-2'], 'spk-1');
    expect(byId(reg2, 'spk-1')).toMatchObject({ displayName: 'Keep', origin: 'manual' });
  });

  it('no name to adopt leaves the root unnamed and unchanged in origin', () => {
    const reg = withSpeakers(2);
    reg.merge(['spk-2'], 'spk-1');
    expect(byId(reg, 'spk-1')).toMatchObject({ displayName: null, origin: 'diarization' });
  });

  it('isLocalUser is OR-ed into the root', () => {
    const reg = withSpeakers(2);
    reg.markLocalUser('spk-2');
    reg.merge(['spk-2'], 'spk-1');
    expect(byId(reg, 'spk-1').isLocalUser).toBe(true);
  });

  it('children of a merged speaker are re-pointed to the new root', () => {
    const reg = withSpeakers(4);
    reg.merge(['spk-1'], 'spk-2'); // 1 -> 2
    reg.merge(['spk-2'], 'spk-4'); // 2 -> 4 and 1 -> 4
    expect(reg.list().map((s) => s.mergedInto)).toEqual(['spk-4', 'spk-4', null, null]);
  });

  describe('validation (nothing changes on an error)', () => {
    const cases: Array<[string, (r: SpeakerRegistry) => MergeResult, string]> = [
      ['empty from', (r) => r.merge([], 'spk-1'), 'empty'],
      ['more than 50 in from', (r) => r.merge(Array.from({ length: 51 }, (_, i) => `spk-${i + 1}`), 'spk-1'), 'too_many'],
      ['malformed from id', (r) => r.merge(['nope'], 'spk-1'), 'malformed'],
      ['malformed into id', (r) => r.merge(['spk-2'], 'spk-0'), 'malformed'],
      ['non-string id', (r) => r.merge([5 as unknown as string], 'spk-1'), 'malformed'],
      ['self merge', (r) => r.merge(['spk-1'], 'spk-1'), 'self'],
      ['self merge among others', (r) => r.merge(['spk-2', 'spk-1'], 'spk-1'), 'self'],
      ['unknown into', (r) => r.merge(['spk-1'], 'spk-9'), 'not_found'],
      ['unknown from', (r) => r.merge(['spk-1', 'spk-9'], 'spk-2'), 'not_found'],
    ];
    it.each(cases)('%s', (_name, run, code) => {
      const reg = withSpeakers(3);
      const before = JSON.stringify(reg.toFile());
      expect(mergeCode(run(reg))).toBe(code);
      expect(JSON.stringify(reg.toFile())).toBe(before);
    });

    it('cycle: the root of `into` is among `from`', () => {
      const reg = withSpeakers(3);
      reg.merge(['spk-2'], 'spk-1'); // 2 -> 1
      const before = JSON.stringify(reg.toFile());
      expect(mergeCode(reg.merge(['spk-1'], 'spk-2'))).toBe('cycle');
      expect(JSON.stringify(reg.toFile())).toBe(before);
    });

    it('already merged into a different root is a conflict, and the whole request is rejected', () => {
      const reg = withSpeakers(4);
      reg.merge(['spk-2'], 'spk-1');
      const before = JSON.stringify(reg.toFile());
      expect(mergeCode(reg.merge(['spk-3', 'spk-2'], 'spk-4'))).toBe('already_merged');
      expect(JSON.stringify(reg.toFile())).toBe(before);
    });

    it('51 entries that are duplicates still count as too many (the limit is on the request)', () => {
      const reg = withSpeakers(2);
      expect(mergeCode(reg.merge(Array(51).fill('spk-2'), 'spk-1'))).toBe('too_many');
    });

    it('exactly 50 sources is allowed', () => {
      const reg = new SpeakerRegistry();
      for (let i = 1; i <= 51; i++) reg.bindFinal(0, String(i));
      const from = Array.from({ length: 50 }, (_, i) => `spk-${i + 2}`);
      expect(reg.merge(from, 'spk-1')).toMatchObject({ ok: true, changed: true });
    });
  });
});

describe('markLocalUser and channel speakers', () => {
  it('marks one speaker and clears the others; a merged id marks its root', () => {
    const reg = withSpeakers(3);
    reg.markLocalUser('spk-1');
    reg.markLocalUser('spk-2');
    expect(reg.list().filter((s) => s.isLocalUser).map((s) => s.id)).toEqual(['spk-2']);
    reg.merge(['spk-3'], 'spk-1');
    reg.markLocalUser('spk-3');
    expect(reg.list().filter((s) => s.isLocalUser).map((s) => s.id)).toEqual(['spk-1']);
    expect(reg.markLocalUser('spk-9')).toBe(false);
  });

  it('isLocalUser is absent (not false) when unset', () => {
    const reg = withSpeakers(1);
    expect('isLocalUser' in reg.list()[0]!).toBe(false);
  });

  it('channelSpeaker creates Me (local user) and Others lazily and returns the same ones afterwards', () => {
    const reg = new SpeakerRegistry();
    expect(reg.channelSpeaker('others')).toEqual({ id: 'spk-1', created: true });
    expect(reg.channelSpeaker('me')).toEqual({ id: 'spk-2', created: true });
    expect(reg.channelSpeaker('me')).toEqual({ id: 'spk-2', created: false });
    expect(reg.list()).toEqual([
      { id: 'spk-1', ordinal: 1, label: 'Others', displayName: null, origin: 'channel', mergedInto: null },
      { id: 'spk-2', ordinal: 2, label: 'Me', displayName: null, origin: 'channel', mergedInto: null, isLocalUser: true },
    ]);
  });
});

describe('toFile / fromFile', () => {
  it('round trips speakers, bindings and revision', () => {
    const reg = new SpeakerRegistry();
    reg.bindFinal(0, '1');
    reg.bindFinal(0, '2');
    reg.bindFinal(1, '1');
    reg.rename('spk-1', 'Ayşe');
    reg.merge(['spk-3'], 'spk-1');
    reg.markLocalUser('spk-1');
    const file = reg.toFile();
    expect(file.version).toBe(1);
    expect(file.bindings).toEqual({ 's0:1': 'spk-1', 's0:2': 'spk-2', 's1:1': 'spk-3' });
    expect(file.speakers[0]).toMatchObject({ id: 'spk-1', baseOrigin: 'diarization' });

    const loaded = SpeakerRegistry.fromFile(JSON.parse(JSON.stringify(file)));
    expect(loaded.toFile()).toEqual(file);
    expect(loaded.revision).toBe(reg.revision);
    // behaves like the original afterwards: bindings kept, ordinals continue
    expect(loaded.bindFinal(1, '1')).toEqual({ id: 'spk-3', created: false });
    expect(loaded.bindFinal(2, '1')).toEqual({ id: 'spk-4', created: true });
  });

  it('a missing file gives an empty registry at revision 0', () => {
    for (const missing of [undefined, null]) {
      const reg = SpeakerRegistry.fromFile(missing);
      expect(reg.list()).toEqual([]);
      expect(reg.revision).toBe(0);
    }
  });

  it('synthesizes speakers that segments reference but the file lacks (crash between writes)', () => {
    const reg = new SpeakerRegistry();
    reg.bindFinal(0, '1');
    const loaded = SpeakerRegistry.fromFile(reg.toFile(), ['spk-1', 'spk-3', 'spk-3', 'bogus']);
    expect(loaded.list().map((s) => s.id)).toEqual(['spk-1', 'spk-3']);
    expect(loaded.get('spk-3')).toEqual({ id: 'spk-3', ordinal: 3, label: 'Speaker 3', displayName: null, origin: 'diarization', mergedInto: null });
    expect(loaded.revision).toBeGreaterThan(reg.revision);
    expect(loaded.bindFinal(5, 'x')).toEqual({ id: 'spk-4', created: true });
  });

  it('synthesizes everything when only segments survive', () => {
    const loaded = SpeakerRegistry.fromFile(undefined, ['spk-2', 'spk-1']);
    expect(loaded.list().map((s) => s.id)).toEqual(['spk-1', 'spk-2']);
  });

  it('flattens chains in a corrupt file', () => {
    const file = {
      version: 1,
      revision: 4,
      speakers: [
        { id: 'spk-1', ordinal: 1, label: 'Speaker 1', displayName: null, origin: 'diarization', baseOrigin: 'diarization', mergedInto: 'spk-2' },
        { id: 'spk-2', ordinal: 2, label: 'Speaker 2', displayName: null, origin: 'diarization', baseOrigin: 'diarization', mergedInto: 'spk-3' },
        { id: 'spk-3', ordinal: 3, label: 'Speaker 3', displayName: null, origin: 'diarization', baseOrigin: 'diarization', mergedInto: null },
      ],
      bindings: {},
    };
    const reg = SpeakerRegistry.fromFile(file);
    expect(reg.list().map((s) => s.mergedInto)).toEqual(['spk-3', 'spk-3', null]);
    expect(reg.revision).toBe(5);
  });

  it('breaks cycles, self pointers and dangling pointers', () => {
    const mk = (n: number, mergedInto: string | null) => ({
      id: `spk-${n}`, ordinal: n, label: `Speaker ${n}`, displayName: null, origin: 'diarization', baseOrigin: 'diarization', mergedInto,
    });
    const reg = SpeakerRegistry.fromFile({
      version: 1,
      revision: 0,
      speakers: [mk(1, 'spk-2'), mk(2, 'spk-1'), mk(3, 'spk-3'), mk(4, 'spk-99')],
      bindings: {},
    });
    const merged = reg.list().filter((s) => s.mergedInto !== null);
    // every pointer now goes to a root, no cycle is left
    for (const s of merged) expect(reg.list().find((x) => x.id === s.mergedInto)!.mergedInto).toBeNull();
    expect(byId(reg, 'spk-3').mergedInto).toBeNull();
    expect(byId(reg, 'spk-4').mergedInto).toBeNull();
    expect(merged.length).toBeLessThan(2);
    for (const s of reg.list()) expect(reg.root(s.id)).toBeDefined();
  });

  it('drops garbage entries, duplicate ids and bindings to unknown speakers; ordinals follow the id', () => {
    const reg = SpeakerRegistry.fromFile({
      version: 1,
      revision: 'x',
      speakers: [
        { id: 'spk-2', ordinal: 99, label: '', displayName: '  \u0000 ', origin: 'weird', baseOrigin: 'weird', mergedInto: 5 },
        { id: 'spk-2', ordinal: 2, label: 'dup' },
        { id: 'nope' },
        null,
        'str',
      ],
      bindings: { 's0:1': 'spk-2', 's0:2': 'spk-9', bad: 'spk-2' },
    });
    expect(reg.list()).toEqual([{ id: 'spk-2', ordinal: 2, label: 'Speaker 2', displayName: null, origin: 'diarization', mergedInto: null }]);
    expect(reg.toFile().bindings).toEqual({ 's0:1': 'spk-2' });
    expect(reg.bindFinal(0, '3')).toEqual({ id: 'spk-3', created: true });
  });

  it('a file that is not an object or has another version is repaired to empty and logged', () => {
    const warn = vi.fn();
    const log = { ...silentLogger, warn, child: () => log };
    expect(SpeakerRegistry.fromFile('garbage', [], { log }).list()).toEqual([]);
    expect(SpeakerRegistry.fromFile({ version: 2, speakers: [] }, [], { log }).list()).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('does not log display names (ids and counts only)', () => {
    const lines: string[] = [];
    const log = { ...silentLogger, warn: (m: string, f?: object) => lines.push(JSON.stringify([m, f])), child: () => log };
    const reg = new SpeakerRegistry({ log });
    reg.bindFinal(0, '1');
    reg.rename('spk-1', 'Secret Name');
    SpeakerRegistry.fromFile({ ...reg.toFile(), version: 9 }, ['spk-5'], { log });
    expect(lines.join('')).not.toContain('Secret Name');
  });

  it('list() and get() return copies', () => {
    const reg = withSpeakers(1);
    reg.list()[0]!.displayName = 'tampered';
    reg.get('spk-1')!.displayName = 'tampered';
    expect(reg.list()[0]!.displayName).toBeNull();
    expect(reg.toFile().speakers[0]!.displayName).toBeNull();
  });
});

describe('merge and the local-user flag', () => {
  it('the flag moves to the root and is cleared on the merged speaker', () => {
    const reg = new SpeakerRegistry();
    reg.bindFinal(0, '1');
    reg.bindFinal(0, '2');
    reg.markLocalUser('spk-2');
    reg.merge(['spk-2'], 'spk-1');
    const list = reg.list();
    expect(list.find((s) => s.id === 'spk-1')!.isLocalUser).toBe(true);
    expect(list.find((s) => s.id === 'spk-2')!.isLocalUser).toBeUndefined();
    expect(list.filter((s) => s.isLocalUser)).toHaveLength(1);
  });
});

describe('post-meeting speaker pass helpers (ARCHITECTURE §17.13)', () => {
  it('allocateSpeaker: next ordinal, diarization, revision +1, cap respected', () => {
    const reg = withSpeakers(2);
    const rev = reg.revision;
    expect(reg.allocateSpeaker()).toMatchObject({ id: 'spk-3', ordinal: 3, label: 'Speaker 3', origin: 'diarization', displayName: null });
    expect(reg.revision).toBe(rev + 1);
    const capped = new SpeakerRegistry({ maxSpeakers: 1, log: silentLogger });
    expect(capped.allocateSpeaker()).not.toBeNull();
    expect(capped.allocateSpeaker()).toBeNull();
  });

  it('clearSelfIntroNames drops only self-introduction names', () => {
    const reg = withSpeakers(3);
    reg.selfIntroName('spk-1', 'Rita');
    reg.rename('spk-2', 'Boss');
    reg.autoName('spk-3', 'Ayşe', 'platform');
    const rev = reg.revision;
    expect(reg.clearSelfIntroNames()).toBe(true);
    expect(reg.revision).toBe(rev + 1);
    expect(reg.list().map((s) => [s.displayName, s.origin, s.nameSource])).toEqual([
      [null, 'diarization', undefined],
      ['Boss', 'manual', undefined],
      ['Ayşe', 'platform', undefined],
    ]);
    expect(reg.clearSelfIntroNames()).toBe(false);
    expect(reg.revision).toBe(rev + 1);
  });
});

describe('platform speakers (§16.5)', () => {
  it('one speaker per participant id, origin platform, manual wins, base origin survives a round trip', () => {
    const reg = new SpeakerRegistry();
    const a = reg.platformSpeaker('p1', 'Ayşe')!;
    expect(a.created).toBe(true);
    expect(reg.platformSpeaker('p1', 'Other')).toEqual({ id: a.id, created: false });
    expect(reg.get(a.id)).toMatchObject({ displayName: 'Ayşe', origin: 'platform' });
    expect(reg.platformSpeakerOf('p1')).toBe(a.id);
    expect(reg.autoName(a.id, 'Ayşe K', 'platform')).toBe(true);
    reg.rename(a.id, 'Boss');
    expect(reg.autoName(a.id, 'Ayşe L', 'platform')).toBe(false);
    reg.rename(a.id, null);
    expect(reg.get(a.id)).toMatchObject({ origin: 'platform' });
    const back = SpeakerRegistry.fromFile(JSON.parse(JSON.stringify(reg.toFile())));
    expect(back.platformSpeakerIds()).toEqual(new Set([a.id]));
    const unnamed = reg.platformSpeaker('p2', null)!;
    expect(reg.get(unnamed.id)).toMatchObject({ displayName: null, origin: 'platform' });
  });

  it('a changed participant id with the same unique page name reuses the platform speaker (Teams/Zoom view switch)', () => {
    const reg = new SpeakerRegistry();
    const key = { pageKey: 'ayse', unique: true };
    const a = reg.platformSpeaker('node-1', 'Ayse', key)!;
    const b = reg.platformSpeaker('hash-9', 'Ayse', key)!;
    expect(b).toEqual({ id: a.id, created: false });
    expect(reg.platformSpeakerOf('hash-9')).toBe(a.id);
    expect(reg.list().filter((s) => s.origin === 'platform')).toHaveLength(1);
    // A name two current participants share is never reused: two people, two speakers.
    const c = reg.platformSpeaker('x1', 'Sam', { pageKey: 'sam', unique: false })!;
    const d = reg.platformSpeaker('x2', 'Sam', { pageKey: 'sam', unique: false })!;
    expect(d.id).not.toBe(c.id);
    // A merged speaker leads to the speaker it was merged into (the user said they are one person).
    const e = reg.platformSpeaker('y1', 'Kim', { pageKey: 'kim', unique: true })!;
    reg.merge([e.id], a.id);
    expect(reg.platformSpeaker('y2', 'Kim', { pageKey: 'kim', unique: true })).toEqual({ id: a.id, created: false });
  });

  it('page-name reuse prefers the speaker most recently seen with that name (review M3)', () => {
    const reg = new SpeakerRegistry();
    // Two people called Sam at once: two speakers.
    const first = reg.platformSpeaker('s1', 'Sam', { pageKey: 'sam', unique: false })!;
    const second = reg.platformSpeaker('s2', 'Sam', { pageKey: 'sam', unique: false })!;
    expect(second.id).not.toBe(first.id);
    // Roster updates: s2 left first, s1 was seen last.
    reg.setPlatformPageKey(second.id, 'sam');
    reg.setPlatformPageKey(first.id, 'sam');
    expect(reg.platformSpeaker('s3', 'Sam', { pageKey: 'sam', unique: true })).toEqual({ id: first.id, created: false });
    // Now the other one is seen last.
    reg.setPlatformPageKey(second.id, 'sam');
    expect(reg.platformSpeaker('s4', 'Sam', { pageKey: 'sam', unique: true })).toEqual({ id: second.id, created: false });
  });
});

