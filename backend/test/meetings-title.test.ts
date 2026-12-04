import { describe, expect, it } from 'vitest';
import { normalizeTitle } from '../src/meetings/title';

describe('normalizeTitle', () => {
  it('null clears', () => {
    expect(normalizeTitle(null)).toEqual({ ok: true, title: null });
  });

  it('trims, collapses whitespace and applies NFC', () => {
    expect(normalizeTitle('  Q3    planlama   toplantısı ')).toEqual({ ok: true, title: 'Q3 planlama toplantısı' });
    expect(normalizeTitle('Café')).toEqual({ ok: true, title: 'Café' });
  });

  it.each([undefined, 5, {}, [], true])('rejects non-string %j', (v) => {
    expect(normalizeTitle(v)).toMatchObject({ ok: false });
  });

  it.each(['a\nb', 'a\tb', 'a\u0000b', 'a\u007fb', 'a\u0085b'])('rejects control characters (%j)', (v) => {
    expect(normalizeTitle(v)).toMatchObject({ ok: false });
  });

  it.each(['‪', '‮', '⁦', '⁩'])('rejects bidi control U+%s', (c) => {
    expect(normalizeTitle(`ab${c}cd`)).toMatchObject({ ok: false });
  });

  it.each(['\u200b', '\ufeff', '\u00ad', '\u2060', '\u200e', '\u200f'])('rejects invisible format character U+%s', (c) => {
    expect(normalizeTitle(`ab${c}cd`)).toMatchObject({ ok: false });
  });

  it('keeps ZWNJ and ZWJ (Persian, emoji sequences)', () => {
    expect(normalizeTitle('می\u200cخواهم')).toEqual({ ok: true, title: 'می\u200cخواهم' });
    expect(normalizeTitle('👩\u200d💻 sprint')).toEqual({ ok: true, title: '👩\u200d💻 sprint' });
  });

  it('rejects empty and whitespace-only', () => {
    expect(normalizeTitle('')).toMatchObject({ ok: false });
    expect(normalizeTitle('    ')).toMatchObject({ ok: false });
  });

  it('counts code points, not UTF-16 units', () => {
    expect(normalizeTitle('😀'.repeat(120))).toMatchObject({ ok: true });
    expect(normalizeTitle('😀'.repeat(121))).toMatchObject({ ok: false });
    expect(normalizeTitle('a'.repeat(120))).toMatchObject({ ok: true });
    expect(normalizeTitle('a'.repeat(121))).toMatchObject({ ok: false });
  });

  it('error messages do not echo the value', () => {
    const r = normalizeTitle('secret\ntitle');
    expect(r.ok === false && r.message).not.toContain('secret');
  });
});
