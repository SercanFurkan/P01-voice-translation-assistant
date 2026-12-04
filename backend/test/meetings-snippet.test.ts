import { describe, expect, it } from 'vitest';
import { buildSnippet } from '../src/meetings/snippet';

const marked = (s: { snippet: string; highlights: Array<[number, number]> }) => s.highlights.map(([a, b]) => s.snippet.slice(a, b));

describe('buildSnippet', () => {
  it('highlights the whole word for a prefix match ("İstanbul\'da")', () => {
    const s = buildSnippet("Toplantı İstanbul'da yapılacak", ['istanbul']);
    expect(s.snippet).toBe("Toplantı İstanbul'da yapılacak");
    expect(marked(s)).toEqual(['İstanbul']);
  });

  it('matches across Turkish folding and multiple tokens', () => {
    const s = buildSnippet('ILIK hava, ışık yok', ['ilik', 'isik']);
    expect(marked(s)).toEqual(['ILIK', 'ışık']);
    expect(buildSnippet('toplantıda', ['toplanti']).highlights).toEqual([[0, 10]]);
  });

  it('does not match inside a word', () => {
    expect(buildSnippet('bir istanbul', ['tanbul']).highlights).toEqual([]);
  });

  it('keeps the text whole up to 200 units', () => {
    const t = 'a'.repeat(190) + ' istanbul';
    expect(t.length).toBeLessThanOrEqual(200);
    const s = buildSnippet(t, ['istanbul']);
    expect(s.snippet).toBe(t);
    expect(marked(s)).toEqual(['istanbul']);
  });

  it('cuts a window with ellipses on both sides and shifts highlights', () => {
    const t = `${'lorem '.repeat(60)}İstanbul ${'ipsum '.repeat(60)}`;
    const s = buildSnippet(t, ['istanbul']);
    expect(s.snippet.startsWith('…')).toBe(true);
    expect(s.snippet.endsWith('…')).toBe(true);
    expect(s.snippet.length).toBeLessThan(200);
    expect(marked(s)).toEqual(['İstanbul']);
  });

  it('starts without an ellipsis when the match is near the start, and ends with one', () => {
    const s = buildSnippet(`istanbul ${'x '.repeat(200)}`, ['istanbul']);
    expect(s.snippet.startsWith('istanbul')).toBe(true);
    expect(s.snippet.endsWith('…')).toBe(true);
    expect(s.highlights[0]).toEqual([0, 8]);
  });

  it('cuts at the end without a trailing ellipsis when the window reaches the end', () => {
    const t = `${'abc '.repeat(80)}istanbul son`;
    const s = buildSnippet(t, ['istanbul']);
    expect(s.snippet.startsWith('…')).toBe(true);
    expect(s.snippet.endsWith('…')).toBe(false);
    expect(s.snippet.endsWith('son')).toBe(true);
  });

  it('never splits a word at the window edges', () => {
    const t = `${'x'.repeat(100)} istanbul ${'abcdefg '.repeat(40)}`;
    const s = buildSnippet(t, ['istanbul']);
    expect(s.snippet).toMatch(/…$/);
    expect(s.snippet.slice(0, -1)).toMatch(/(^|\s)\S+$/);
    expect(s.snippet.slice(0, -1).split(' ').pop()).toBe('abcdefg');
    expect(marked(s)).toEqual(['istanbul']);
  });

  it('caps highlights at 10', () => {
    const s = buildSnippet('ab '.repeat(50), ['ab']);
    expect(s.highlights).toHaveLength(10);
    expect(buildSnippet('ab '.repeat(100), ['ab']).highlights).toHaveLength(10);
  });

  it('handles Arabic with harakat in the text', () => {
    const text = 'مَرْحَبًا بالعالم';
    const s = buildSnippet(text, ['مرحبا']);
    expect(marked(s)).toEqual(['مَرْحَبًا']);
  });

  it('uses UTF-16 offsets with surrogate pairs before the match', () => {
    const t = '😀😀 istanbul';
    const s = buildSnippet(t, ['istanbul']);
    expect(s.highlights).toEqual([[5, 13]]);
    expect(marked(s)).toEqual(['istanbul']);
  });

  it('never splits a surrogate pair when cutting', () => {
    const t = `${'😀'.repeat(150)} istanbul ${'😀'.repeat(150)}`;
    const s = buildSnippet(t, ['istanbul']);
    expect(s.snippet).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/);
    expect(marked(s)).toEqual(['istanbul']);
  });

  it('returns no highlights when nothing matches (long text starts at 0)', () => {
    const s = buildSnippet('lorem '.repeat(100), ['zzz']);
    expect(s.highlights).toEqual([]);
    expect(s.snippet.startsWith('lorem')).toBe(true);
  });
});
