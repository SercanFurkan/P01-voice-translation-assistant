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

  it('keeps the emoji tag characters of subdivision flags (England)', () => {
    const england = '\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}';
    expect(normalizeTitle(`${england} final`)).toEqual({ ok: true, title: `${england} final` });
    expect(normalizeTitle('ab\u{E0001}cd')).toMatchObject({ ok: false }); // LANGUAGE TAG is below the allowed range
    expect(normalizeTitle('ab\u{E0067}cd')).toMatchObject({ ok: false }); // lone tag character
    expect(normalizeTitle('\u{1F3F4}\u{E0067}\u{E0062}')).toMatchObject({ ok: false }); // not terminated by U+E007F
    expect(normalizeTitle('\u{E0067}\u{E007F} x')).toMatchObject({ ok: false }); // tags without the black flag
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
