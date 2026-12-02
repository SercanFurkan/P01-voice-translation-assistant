import { describe, expect, it } from 'vitest';
import { MAX_SPEAKER_NAME_LENGTH } from '@p01/shared';
import { normalizeSpeakerName } from '../src/speakers/names';

const ok = (input: unknown) => {
  const r = normalizeSpeakerName(input);
  if (!r.ok) throw new Error(`expected ok, got: ${r.reason}`);
  return r.name;
};
const bad = (input: unknown) => {
  const r = normalizeSpeakerName(input);
  if (r.ok) throw new Error(`expected failure, got: ${r.name}`);
  return r.reason;
};

describe('normalizeSpeakerName', () => {
  it('trims and keeps ordinary names', () => {
    expect(ok('  Ayşe Yılmaz ')).toBe('Ayşe Yılmaz');
    expect(ok('A')).toBe('A');
  });

  it('collapses whitespace runs (spaces, tabs, line breaks, NBSP) to one space', () => {
    expect(ok('Ayşe    Yılmaz')).toBe('Ayşe Yılmaz');
    expect(ok('Ayşe\t\nYılmaz')).toBe('Ayşe Yılmaz');
    expect(ok('Ayşe  Yılmaz')).toBe('Ayşe Yılmaz');
  });

  it('normalizes to NFC (decomposed input equals precomposed input)', () => {
    const decomposed = 'Ayşe'.normalize('NFD');
    expect(decomposed).not.toBe('Ayşe');
    expect(ok(decomposed)).toBe('Ayşe');
  });

  it('rejects control characters', () => {
    for (const c of ['\u0000', '\u0007', '\u001b', '\u007f', '\u0085']) expect(bad(`Ay${c}se`)).toMatch(/control/i);
  });

  it('rejects bidi controls U+202A-U+202E and U+2066-U+2069, but not other format characters', () => {
    for (const cp of [0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069]) {
      expect(bad(`Ay${String.fromCodePoint(cp)}se`)).toMatch(/direction/i);
    }
    expect(ok('Ay\u200Bse')).toBe('Ayse'); // other invisible format characters are stripped, not rejected
  });

  it('length is counted in code points after normalization: 1..60', () => {
    expect(bad('')).toMatch(/empty/i);
    expect(bad('   \n\t ')).toMatch(/empty/i);
    expect(ok('x'.repeat(MAX_SPEAKER_NAME_LENGTH))).toHaveLength(MAX_SPEAKER_NAME_LENGTH);
    expect(bad('x'.repeat(MAX_SPEAKER_NAME_LENGTH + 1))).toMatch(/at most 60/);
    // 60 emoji = 60 code points (120 UTF-16 units) is fine, 61 is not
    expect(ok('😀'.repeat(60))).toBe('😀'.repeat(60));
    expect(bad('😀'.repeat(61))).toMatch(/at most 60/);
    // trimming happens before counting
    expect(ok(` ${'y'.repeat(60)} `)).toBe('y'.repeat(60));
  });

  it('rejects non-strings', () => {
    for (const v of [null, undefined, 5, {}, [], true]) expect(bad(v)).toMatch(/string/i);
  });

  it('strips invisible format characters (zero-width, LRM/RLM/ALM, U+061C, BOM, soft hyphen)', () => {
    for (const cp of [0x200b, 0x200e, 0x200f, 0x061c, 0xfeff, 0x00ad, 0x2060]) {
      expect(ok(`Ay${String.fromCodePoint(cp)}se`)).toBe('Ayse');
    }
    expect(ok('\u200BAyşe\u200F')).toBe('Ayşe');
    expect(ok('Ay\u200B se')).toBe('Ay se');
  });

  it('keeps ZWNJ and ZWJ between two visible characters (emoji sequences, Persian names), strips them elsewhere', () => {
    const cp = (...codes: number[]): string => String.fromCodePoint(...codes);
    const zwj = cp(0x200d);
    const zwnj = cp(0x200c);
    const zwsp = cp(0x200b);
    const emoji = `${cp(0x1f469)}${zwj}${cp(0x1f4bb)} Ay${cp(0x15f)}e`;
    expect(ok(emoji)).toBe(emoji);
    const persian = cp(0x645, 0x6cc) + zwnj + cp(0x62e, 0x648, 0x627, 0x647, 0x645);
    expect(ok(persian)).toBe(persian);
    expect(ok(`${zwj}Ayse${zwnj}`)).toBe('Ayse');
    expect(ok(`A${zwj}${zwsp}b`)).toBe('Ab');
    expect(ok(`A ${zwj} b`)).toBe('A b');
    expect(ok(`A${zwj}${zwj}b`)).toBe('Ab');
  });

  it('rejects names whose characters are all invisible or blank-looking', () => {
    for (const bad_ of ['\u200B', '\u200B\u200C\u200D', '\u200E\u200F\u061C', '\uFEFF', ' \u200B ', '\u3164', '\u2800\u2800', '\u115F\u1160']) {
      expect(bad(bad_)).toMatch(/empty|visible/i);
    }
  });

  it('accepts a name made of a single number, punctuation or symbol; rejects marks only', () => {
    expect(ok('1')).toBe('1');
    expect(ok('?')).toBe('?');
    expect(ok('😀')).toBe('😀');
    expect(bad('́')).toMatch(/visible/i); // a lone combining accent shows nothing by itself
  });
});
