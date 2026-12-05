import { describe, expect, it } from 'vitest';
import { checkTitle } from '../src/meetings/title';

describe('checkTitle', () => {
  it('normalises, collapses whitespace and trims', () => {
    expect(checkTitle('  a   b\u00a0 c  ')).toEqual({ ok: true, value: 'a b c' });
    expect(checkTitle('cafe\u0301')).toEqual({ ok: true, value: 'caf\u00e9' });
  });
  it('rejects empty, line breaks and control characters before collapsing whitespace', () => {
    expect(checkTitle('  ')).toEqual({ ok: false, reason: 'empty' });
    expect(checkTitle('a\nb')).toEqual({ ok: false, reason: 'bad-chars' });
    expect(checkTitle('a\tb')).toEqual({ ok: false, reason: 'bad-chars' });
    expect(checkTitle('a\u0000b')).toEqual({ ok: false, reason: 'bad-chars' });
  });
  it('rejects format characters except ZWNJ and ZWJ', () => {
    expect(checkTitle('a‮b')).toEqual({ ok: false, reason: 'bad-chars' });
    expect(checkTitle('a​b')).toEqual({ ok: false, reason: 'bad-chars' });
    expect(checkTitle('a‌b').ok).toBe(true);
    expect(checkTitle('a‍b').ok).toBe(true);
  });
  it('counts code points: 120 emoji pass, 121 do not', () => {
    expect(checkTitle('😀'.repeat(120)).ok).toBe(true);
    expect(checkTitle('😀'.repeat(121))).toEqual({ ok: false, reason: 'too-long' });
  });
});
