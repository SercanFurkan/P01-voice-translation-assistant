import { describe, expect, it } from 'vitest';
import { MAX_GLOSSARY_MATCHES, type GlossaryEntry } from '@p01/shared';
import { GlossaryMatcher, matcherFor, occursIn } from '../src/glossary/matcher';
import { notesTexts } from '../src/session/notes-coordinator';

const entry = (term: string, en?: string, extra: Partial<GlossaryEntry> = {}): GlossaryEntry => ({
  term,
  translations: en === undefined ? {} : { en },
  ...extra,
});
const terms = (m: GlossaryMatcher, text: string | string[], target: 'en' | 'tr' = 'en') => m.match(Array.isArray(text) ? text : [text], target).map((h) => h.term);

describe('whole word vs substring (ARCHITECTURE §22.2)', () => {
  it('a term never matches inside another word', () => {
    expect(occursIn('ankara toplantisi', 'kar')).toBe(false);
    expect(occursIn('the spr review', 'pr')).toBe(false);
    expect(occursIn('kar orani artti', 'kar')).toBe(true);
    expect(occursIn('see the pr now', 'pr')).toBe(true);
  });

  it('a short term does not match a word that merely starts with it', () => {
    expect(occursIn('pri ve fiyat', 'pr')).toBe(false);
    expect(occursIn('karar verdik', 'kar')).toBe(false);
  });

  it('a long term matches with a short inflection (Turkish suffixes without an apostrophe)', () => {
    expect(occursIn('yeni urunler geldi', 'urun')).toBe(false); // 4 characters: too short for this rule
    expect(occursIn('roadmap lari konustuk', 'roadmap')).toBe(true);
    expect(occursIn('budgetlerimiz', 'budget')).toBe(false); // 'lerimiz' = 7 letters: more than the allowed suffix
    expect(occursIn('budgetler', 'budget')).toBe(true);
    expect(occursIn('roadmapx9', 'roadmap')).toBe(false); // a digit right after the letters is not a boundary
  });

  it('an apostrophe starts a suffix for every term length: "PR\'ı"', () => {
    expect(occursIn("pr'i inceledim", 'pr')).toBe(true);
    expect(occursIn('pr’ın', 'pr')).toBe(true);
    expect(occursIn("ar-ge'nin butcesi", 'ar-ge')).toBe(true);
  });

  it('punctuation and the ends of the text are boundaries', () => {
    expect(occursIn('(pr)', 'pr')).toBe(true);
    expect(occursIn('pr.', 'pr')).toBe(true);
    expect(occursIn('pr', 'pr')).toBe(true);
    expect(occursIn('a/pr', 'pr')).toBe(true);
  });

  it('multi-word terms match across any whitespace', () => {
    const m = new GlossaryMatcher([entry('release candidate', 'RC')]);
    expect(terms(m, 'the  Release\n candidate is out')).toEqual(['release candidate']);
  });
});

describe('Turkish-aware case folding', () => {
  it.each([
    ['İstanbul', 'istanbul ofisi', true],
    ['istanbul', 'İSTANBUL ofisi', true],
    ['İstanbul', "ISTANBUL'da toplanti", true],
    ['Istanbul', 'İstanbul’da', true],
    ['ılık', 'ILIK hava', true],
    ['şirket', 'SIRKET toplantisi', true],
    ['Ar-Ge', 'ar-ge ekibi', true],
    ['İstanbul', 'izmir', false],
  ])('term %s in "%s" -> %s', (term, text, expected) => {
    const m = new GlossaryMatcher([entry(term, 'X')]);
    expect(terms(m, text)).toEqual(expected ? [term] : []);
  });
});

describe('selection', () => {
  it('finds terms in any of the texts (sentence and context lines)', () => {
    const m = new GlossaryMatcher([entry('Minuvo', 'Minuvo'), entry('Ar-Ge', 'R&D')]);
    expect(terms(m, ['Ar-Ge bütçesi', 'Minuvo lansmanı'])).toEqual(['Minuvo', 'Ar-Ge']);
    expect(terms(m, ['Ar-Ge bütçesi'])).toEqual(['Ar-Ge']);
  });

  it('longer terms come first, then glossary order', () => {
    const m = new GlossaryMatcher([entry('api', 'API'), entry('api gateway', 'API gateway'), entry('gateway', 'gateway')]);
    expect(terms(m, 'api gateway is down')).toEqual(['api gateway', 'gateway', 'api']);
    const same = new GlossaryMatcher([entry('bb', 'x'), entry('aa', 'y')]);
    expect(terms(same, 'aa bb')).toEqual(['bb', 'aa']);
  });

  it('at most 20 entries per call (the longest ones win)', () => {
    const many = Array.from({ length: 30 }, (_, i) => entry(`term${String(i).padStart(2, '0')}x${'y'.repeat(i)}`, `T${i}`));
    const m = new GlossaryMatcher(many);
    const text = many.map((e) => e.term).join(' ');
    const hits = m.match([text], 'en');
    expect(hits).toHaveLength(MAX_GLOSSARY_MATCHES);
    expect(hits[0]!.term).toBe(many[29]!.term);
    expect(m.match([text], 'en', 5)).toHaveLength(5);
  });

  it('gives the translation of the call target, skipping entries that say nothing for it', () => {
    const m = new GlossaryMatcher([
      { term: 'Ar-Ge', translations: { en: 'R&D', de: 'F&E' } },
      { term: 'Sprint', translations: { de: 'Sprint' } },
      { term: 'Minuvo', translations: {}, doNotTranslate: true, note: 'product' },
    ]);
    expect(m.match(['Ar-Ge Sprint Minuvo'], 'en')).toEqual([
      { term: 'Minuvo', doNotTranslate: true, note: 'product' },
      { term: 'Ar-Ge', translation: 'R&D' },
    ]);
    // longest first; equal lengths keep glossary order (Sprint before Minuvo)
    expect(m.match(['Ar-Ge Sprint Minuvo'], 'de')).toEqual([
      { term: 'Sprint', translation: 'Sprint' },
      { term: 'Minuvo', doNotTranslate: true, note: 'product' },
      { term: 'Ar-Ge', translation: 'F&E' },
    ]);
  });

  it('doNotTranslate wins over a translation; a note is passed along', () => {
    const m = new GlossaryMatcher([{ term: 'Zoom', translations: { en: 'Zoom call' }, doNotTranslate: true, note: 'tool' }]);
    expect(m.match(['Zoom'], 'en')).toEqual([{ term: 'Zoom', doNotTranslate: true, note: 'tool' }]);
  });

  it('nothing matches: empty result (the caller then sends the request unchanged)', () => {
    const m = new GlossaryMatcher([entry('Ar-Ge', 'R&D')]);
    expect(m.match(['Merhaba dünya'], 'en')).toEqual([]);
    expect(m.match([], 'en')).toEqual([]);
    expect(m.match([''], 'en')).toEqual([]);
  });

  it('matcherFor gives null for no glossary or an empty one', () => {
    expect(matcherFor(null)).toBeNull();
    expect(matcherFor({ entries: [] })).toBeNull();
    expect(matcherFor({ entries: [entry('a', 'b')] })).not.toBeNull();
  });

  it('a multi-word term does not match across the end of one text and the start of the next', () => {
    const m = new GlossaryMatcher([entry('release candidate', 'RC')]);
    expect(m.match(['We shipped the release', 'candidate lists are long'], 'en')).toEqual([]);
    expect(m.match(['We shipped the release candidate today', 'unrelated'], 'en').map((h) => h.term)).toEqual(['release candidate']);
    expect(m.match(['unrelated', 'the Release   Candidate is out'], 'en').map((h) => h.term)).toEqual(['release candidate']);
  });

  it('500 entries against a long text do bounded work (a generous limit, so a loaded machine does not flake)', () => {
    const entries = Array.from({ length: 500 }, (_, i) => entry(`kelime${i}`, `word${i}`));
    const m = new GlossaryMatcher(entries);
    const text = 'lorem ipsum '.repeat(2000);
    const start = performance.now();
    m.match([text], 'en');
    expect(performance.now() - start).toBeLessThan(10_000);
  });
});

describe('texts of notes for matching', () => {
  it('include the moment texts, so a term that only a moment mentions is found', () => {
    const notes = {
      title: 't', overview: 'o', keywords: [], keyPoints: [], decisions: [], actionItems: [], openQuestions: [],
      moments: [{ text: 'Ar-Ge bütçesi onaylandı', kind: 'decision', atMs: 1000, sourceSegmentIds: [] }],
    } as never;
    const m = new GlossaryMatcher([entry('Ar-Ge', 'R&D')]);
    expect(m.match(notesTexts(notes), 'en').map((h) => h.term)).toEqual(['Ar-Ge']);
  });
});
