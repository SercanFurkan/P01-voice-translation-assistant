import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { foldForSearch, foldWithOffsets, searchTokens, toFtsQuery } from '../src/meetings/search-text';

describe('foldForSearch', () => {
  it('folds all four Turkish I forms to i', () => {
    for (const s of ['I', 'İ', 'ı', 'i']) expect(foldForSearch(s)).toBe('i');
    expect(foldForSearch('İstanbul')).toBe(foldForSearch('istanbul'));
    expect(foldForSearch('ISTANBUL')).toBe('istanbul');
    expect(foldForSearch('ILIK')).toBe(foldForSearch('ılık'));
    expect(foldForSearch('ılık')).toBe('ilik');
  });

  it('folds Turkish diacritics', () => {
    expect(foldForSearch('şirket')).toBe(foldForSearch('SIRKET'));
    expect(foldForSearch('ğüşöçâ')).toBe('gusoca');
    expect(foldForSearch('ÖĞÜŞÇ')).toBe('ogusc');
  });

  it('folds Arabic harakat, tatweel, hamza-alef, wasla and maksura', () => {
    expect(foldForSearch('مَرْحَبًا')).toBe('مرحبا');
    expect(foldForSearch('مـــرحبا')).toBe('مرحبا');
    expect(foldForSearch('أإآ')).toBe('ااا');
    expect(foldForSearch('ٱ')).toBe('ا');
    expect(foldForSearch('ى')).toBe('ي');
    expect(foldForSearch('مؤتمر')).toBe(foldForSearch('مءتمر'.replace('ء', 'و')));
    expect(foldForSearch('ة')).toBe('ة');
  });

  it('folds Russian yo and short i', () => {
    expect(foldForSearch('ёлка')).toBe(foldForSearch('елка'));
    expect(foldForSearch('Йод')).toBe('иод');
  });

  it('works on decomposed input', () => {
    expect(foldForSearch('İstanbul')).toBe('istanbul');
    expect(foldForSearch('şirket')).toBe('sirket');
  });
});

describe('foldWithOffsets', () => {
  it('returns the same text as foldForSearch', () => {
    const s = 'İstanbul\'da ışık 😀 مَرْحَبًا ёлка';
    expect(foldWithOffsets(s).text).toBe(foldForSearch(s));
  });

  it('maps every folded unit back to its original UTF-16 range', () => {
    const s = 'aİb';
    const m = foldWithOffsets(s);
    expect(m.text).toBe('aib');
    expect(m.starts).toEqual([0, 1, 2]);
    expect(m.ends).toEqual([1, 2, 3]);
  });

  it('handles surrogate pairs and dropped characters', () => {
    const s = 'x😀ـy';
    const m = foldWithOffsets(s);
    expect(m.text).toBe('x😀y');
    expect(m.starts).toEqual([0, 1, 1, 4]);
    expect(m.ends).toEqual([1, 4, 4, 5]); // the dropped tatweel is covered by the emoji's range
    expect(m.starts.length).toBe(m.text.length);
  });

  it('keeps the base character range on decomposed input', () => {
    const m = foldWithOffsets('İz');
    expect(m.text).toBe('iz');
    expect(m.starts).toEqual([0, 2]);
    expect(m.ends).toEqual([2, 3]); // the combining dot belongs to the I
  });

  it('covers a dropped mark at the end of a word (decomposed "KILIÇ")', () => {
    const s = 'KILIC\u0327 x';
    const m = foldWithOffsets(s);
    expect(m.text).toBe('kilic x');
    expect(m.ends[4]).toBe(6); // the C reaches past U+0327
    expect(s.slice(m.starts[4]!, m.ends[4]!)).toBe('C\u0327');
    expect(m.starts.length).toBe(m.text.length);
    expect(m.ends.every((e, i) => e > m.starts[i]!)).toBe(true);
  });

  it('keeps a leading dropped mark harmless', () => {
    const m = foldWithOffsets('\u0327a');
    expect(m.text).toBe('a');
    expect(m.starts).toEqual([1]);
  });
});

describe('searchTokens', () => {
  it('folds, drops short tokens and duplicates, keeps order', () => {
    const r = searchTokens("  İstanbul'da a toplantı ISTANBUL'DA x1 ");
    expect(r).toEqual({ ok: true, tokens: ['istanbul', 'da', 'toplanti', 'x1'] });
  });

  it('keeps the first 8 tokens', () => {
    const r = searchTokens('aa bb cc dd ee ff gg hh ii jj');
    expect(r).toEqual({ ok: true, tokens: ['aa', 'bb', 'cc', 'dd', 'ee', 'ff', 'gg', 'hh'] });
  });

  it('accepts 200 code points and rejects 201 (astral characters count once)', () => {
    expect(searchTokens('a'.repeat(200)).ok).toBe(true);
    const long = searchTokens('a'.repeat(201));
    expect(long).toMatchObject({ ok: false, reason: 'too_long' });
    expect(searchTokens('😀'.repeat(200) + ' ab').ok).toBe(false);
    expect(searchTokens('ab' + '😀'.repeat(198)).ok).toBe(true);
  });

  it('fails typed for empty and token-less queries', () => {
    expect(searchTokens('   ')).toMatchObject({ ok: false, reason: 'empty' });
    expect(searchTokens('a b !!')).toMatchObject({
      ok: false,
      reason: 'no_tokens',
      message: 'q must contain a word of at least 2 letters or digits',
    });
  });

  it('never yields tokens with FTS syntax characters', () => {
    const r = searchTokens('"foo" OR bar* NEAR(baz) -qux');
    expect(r.ok && r.tokens.every((t) => /^[\p{L}\p{N}]+$/u.test(t))).toBe(true);
  });
});

describe('toFtsQuery', () => {
  it('emits quoted prefix terms joined by spaces', () => {
    expect(toFtsQuery(['istanbul', 'toplanti'])).toBe('"istanbul"* "toplanti"*');
    expect(toFtsQuery(['ab'])).toBe('"ab"*');
  });
});

describe('raw unicode61 probe', () => {
  it('documents why the folded column exists', () => {
    const db = new DatabaseSync(':memory:');
    db.exec("CREATE VIRTUAL TABLE t USING fts5(b, tokenize = 'unicode61 remove_diacritics 2')");
    db.prepare('INSERT INTO t(b) VALUES (?)').run('ılık su');
    db.prepare('INSERT INTO t(b) VALUES (?)').run('İstanbul');
    const hits = (q: string) => db.prepare('SELECT COUNT(*) AS n FROM t WHERE t MATCH ?').get(q)!.n;
    expect(hits('"ILIK"')).toBe(0);
    expect(hits('"istanbul"')).toBe(1);
    db.close();
  });
});
