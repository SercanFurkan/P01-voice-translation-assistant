import { MAX_GLOSSARY_MATCHES, type Glossary, type GlossaryEntry, type GlossaryHit, type LanguageCode } from '@p01/shared';
import { foldForSearch } from '../meetings/search-text';

/*
 * Glossary matcher (ARCHITECTURE §22.2). Pure. Text and terms are folded with foldForSearch (all Turkish I forms equal,
 * diacritics and case ignored) and whitespace is collapsed. A term occurs when
 *  - it starts at a word boundary (never inside another word: "kar" is not in "ankara"), and
 *  - it ends at a word boundary, or at an apostrophe followed by a suffix ("PR'ı"), or - for terms of at least
 *    MIN_INFLECTION_TERM_LENGTH folded characters - is followed by at most MAX_INFLECTION_LETTERS letters
 *    (Turkish suffixes without an apostrophe: "ürünler").
 */

export const MIN_INFLECTION_TERM_LENGTH = 5;
export const MAX_INFLECTION_LETTERS = 6;

const LETTER_OR_DIGIT = /[\p{L}\p{N}\p{M}]/u;
const LETTER = /[\p{L}\p{M}]/u;

function fold(text: string): string {
  return foldForSearch(text).replace(/\s+/gu, ' ').trim();
}

function charBefore(text: string, index: number): string {
  if (index <= 0) return '';
  const low = text.charCodeAt(index - 1);
  // a surrogate pair is one character
  if (low >= 0xdc00 && low <= 0xdfff && index >= 2) return text.slice(index - 2, index);
  return text[index - 1]!;
}

/** Does the folded `term` occur in the folded `text` under the rules above? */
export function occursIn(text: string, term: string): boolean {
  if (term === '') return false;
  const inflect = [...term].length >= MIN_INFLECTION_TERM_LENGTH;
  for (let from = 0; ; ) {
    const at = text.indexOf(term, from);
    if (at < 0) return false;
    from = at + 1;
    const before = charBefore(text, at);
    if (before !== '' && LETTER_OR_DIGIT.test(before)) continue; // inside another word
    const tail = [...text.slice(at + term.length, at + term.length + 40)];
    const next = tail[0];
    if (next === undefined || !LETTER_OR_DIGIT.test(next)) return true; // boundary, or apostrophe + suffix
    if (!inflect) continue;
    let letters = 0;
    while (letters < tail.length && LETTER.test(tail[letters]!)) letters++;
    // At most a few letters, then a real boundary (not a digit, not more than MAX_INFLECTION_LETTERS letters).
    const after = tail[letters];
    if (letters <= MAX_INFLECTION_LETTERS && (after === undefined || !LETTER_OR_DIGIT.test(after))) return true;
  }
}

interface Indexed {
  entry: GlossaryEntry;
  folded: string;
  order: number;
}

export class GlossaryMatcher {
  /** Longest folded term first, then glossary order. */
  private readonly entries: Indexed[];

  constructor(entries: readonly GlossaryEntry[]) {
    this.entries = entries
      .map((entry, order) => ({ entry, folded: fold(entry.term), order }))
      .filter((e) => e.folded !== '')
      .sort((a, b) => [...b.folded].length - [...a.folded].length || a.order - b.order);
  }

  /** The terms as written in the glossary, glossary order (recognition hints for the speech service). */
  terms(): string[] {
    return [...this.entries].sort((a, b) => a.order - b.order).map((e) => e.entry.term);
  }

  get size(): number {
    return this.entries.length;
  }

  /**
   * Entries whose term occurs in any of `texts` (the sentence first, then its context), ready for the model:
   * only entries that tell the model something for `target` (a translation into it, or "do not translate"),
   * at most `limit`, longest term first.
   */
  match(texts: readonly string[], target: LanguageCode, limit = MAX_GLOSSARY_MATCHES): GlossaryHit[] {
    // Each text on its own: a multi-word term must not match across the end of one sentence and the start of the next.
    const haystacks = texts.map(fold).filter((t) => t !== '');
    if (haystacks.length === 0) return [];
    const hits: GlossaryHit[] = [];
    for (const { entry, folded } of this.entries) {
      if (hits.length >= limit) break;
      const translation = entry.translations[target];
      if (entry.doNotTranslate !== true && (translation === undefined || translation === '')) continue;
      if (!haystacks.some((h) => occursIn(h, folded))) continue;
      hits.push({
        term: entry.term,
        ...(entry.doNotTranslate === true ? { doNotTranslate: true } : { translation: translation as string }),
        ...(entry.note !== undefined ? { note: entry.note } : {}),
      });
    }
    return hits;
  }
}

/** Matcher of a stored glossary; null when there is none. */
export function matcherFor(glossary: Pick<Glossary, 'entries'> | null): GlossaryMatcher | null {
  return glossary && glossary.entries.length > 0 ? new GlossaryMatcher(glossary.entries) : null;
}
