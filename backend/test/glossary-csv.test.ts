import { describe, expect, it } from 'vitest';
import type { GlossaryEntry } from '@p01/shared';
import { csvToEntries, entriesToCsv, parseCsv } from '../src/glossary/csv';
import { normalizeGlossaryEntries } from '../src/glossary/validate';

const roundTrip = (entries: GlossaryEntry[]): GlossaryEntry[] => {
  const csv = csvToEntries(entriesToCsv(entries));
  if (!csv.ok) throw new Error(csv.message);
  const back = normalizeGlossaryEntries(csv.value);
  if (!back.ok) throw new Error(back.message);
  return back.value;
};

describe('glossary CSV', () => {
  it('round trip keeps quotes, commas and line breaks inside cells', () => {
    const entries: GlossaryEntry[] = [
      { term: 'Ar-Ge', translations: { en: 'R&D', de: 'F&E' } },
      { term: 'He said "hi", twice', translations: { en: 'Er sagte "hi", zweimal' }, note: 'a "quoted", comma note' },
      { term: 'Minuvo', translations: {}, doNotTranslate: true, note: 'product name' },
      { term: 'ışık, şiir', translations: { tr: 'ışık, şiir', en: 'light, poem' } },
    ];
    expect(roundTrip(entries)).toEqual(entries);
  });

  it('a note with a line break inside quotes survives parsing (cell level)', () => {
    const parsed = parseCsv('term,en\r\n"a\r\nb","c ""d"" e"\r\n');
    expect(parsed).toEqual({ ok: true, value: [['term', 'en'], ['a\r\nb', 'c "d" e']] });
  });

  it('export has a stable header: only languages that have a value, in LANGUAGE_CODES order', () => {
    const csv = entriesToCsv([{ term: 'a', translations: { de: 'b', tr: 'c' } }, { term: 'x', translations: { en: 'y' } }]);
    expect(csv).toBe('\ufeffterm,tr,en,de,doNotTranslate,note\r\na,c,,b,,\r\nx,,y,,,\r\n');
  });

  it('the export starts with a UTF-8 BOM (Excel reads Turkish letters), and it round-trips with or without it', () => {
    const entries: GlossaryEntry[] = [{ term: 'İstanbul', translations: { en: 'Istanbul', tr: 'Şişli' }, note: 'çğıöşü' }];
    const csv = entriesToCsv(entries);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(roundTrip(entries)).toEqual(entries);
    const withoutBom = csvToEntries(csv.slice(1));
    expect(withoutBom).toEqual(csvToEntries(csv));
  });

  it('a value that already starts with an apostrophe and a formula character round-trips', () => {
    const entries: GlossaryEntry[] = [
      { term: "'=x", translations: { en: "''+1" }, note: "'@home" },
      { term: "'plain", translations: { en: "it's" } },
    ];
    expect(entriesToCsv(entries)).toContain("''=x");
    expect(roundTrip(entries)).toEqual(entries);
  });

  it('text after the closing quote of a cell is rejected', () => {
    for (const bad of ['term,en\n"abc"def,x\n', 'term,en\n"abc" ,x\n', 'term,en\n"abc""x"y,x\n', 'term,en\n"a"b"c",x\n']) {
      const parsed = parseCsv(bad);
      expect(parsed.ok, bad).toBe(false);
    }
    expect(parseCsv('term,en\n"abc",x\n"d""e",y\n').ok).toBe(true);
    expect(parseCsv('term,en\r\n"abc",x\r\n').ok).toBe(true);
  });

  it('spreadsheet formulas are neutralised on export and restored on import', () => {
    const entries: GlossaryEntry[] = [{ term: '=SUM(A1)', translations: { en: '+1' }, note: '@home' }, { term: '-5% margin', translations: { en: '-5%' } }];
    const csv = entriesToCsv(entries);
    expect(csv).toContain("'=SUM(A1)");
    expect(csv).toContain("'+1");
    expect(csv).toContain("'@home");
    expect(roundTrip(entries)).toEqual(entries);
  });

  it('imports a BOM, LF line ends, blank lines and the "true"/"false" flags', () => {
    const csv = '﻿term,en,doNotTranslate,note\nMinuvo,,TRUE,keep\n\nSprint,sprint,false,\n';
    const r = csvToEntries(csv);
    expect(r).toEqual({
      ok: true,
      value: [
        { term: 'Minuvo', translations: {}, doNotTranslate: true, note: 'keep' },
        { term: 'Sprint', translations: { en: 'sprint' } },
      ],
    });
  });

  it('the language columns may come in any order and a short row is padded', () => {
    expect(csvToEntries('en,term\nR&D\n')).toEqual({ ok: true, value: [{ term: '', translations: { en: 'R&D' } }] });
  });

  it.each([
    ['no header columns it knows', 'foo,bar\n1,2\n'],
    ['a duplicate column', 'term,en,en\na,b,c\n'],
    ['no term column', 'en\nfoo\n'],
    ['an unterminated quote', 'term,en\n"a,b\n'],
    ['a quote inside an unquoted cell', 'term,en\na"b,c\n'],
    ['more cells than the header', 'term,en\na,b,c\n'],
    ['a bad doNotTranslate flag', 'term,doNotTranslate\na,maybe\n'],
    ['nothing at all', ''],
  ])('rejects %s', (_name, text) => {
    expect(csvToEntries(text).ok).toBe(false);
  });

  it('rejects more than 500 rows while reading (no unbounded growth)', () => {
    const rows = ['term,en', ...Array.from({ length: 600 }, (_, i) => `t${i},e${i}`)].join('\n');
    expect(csvToEntries(rows)).toMatchObject({ ok: false, message: expect.stringContaining('500') });
  });

  it('an entry that fails validation after import is reported by row index, without the value', () => {
    const r = csvToEntries('term,en\nsecret-term,\n');
    expect(r.ok).toBe(true);
    const checked = normalizeGlossaryEntries(r.ok ? r.value : []);
    expect(checked).toEqual({ ok: false, message: 'entries[0] needs a translation or doNotTranslate.' });
  });
});
