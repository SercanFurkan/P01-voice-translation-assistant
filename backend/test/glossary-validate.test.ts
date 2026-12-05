import { describe, expect, it } from 'vitest';
import { MAX_GLOSSARY_ENTRIES, MAX_GLOSSARY_NAME_LENGTH, MAX_GLOSSARY_NOTE_LENGTH, MAX_GLOSSARY_TERM_LENGTH } from '@p01/shared';
import { normalizeGlossaryEntries, normalizeGlossaryName, termKey } from '../src/glossary/validate';

const ok = (term: string, over: Record<string, unknown> = {}) => ({ term, translations: { en: 'x' }, ...over });
const message = (value: unknown): string => {
  const r = normalizeGlossaryEntries(value);
  if (r.ok) throw new Error('expected failure');
  return r.message;
};

describe('glossary entries', () => {
  it('normalises terms (NFC, single line, trimmed) and drops empty optional values', () => {
    const r = normalizeGlossaryEntries([{ term: '  Ar-Ge  ', translations: { en: ' R&D ', de: '   ' }, note: '  ' }]);
    expect(r).toEqual({ ok: true, value: [{ term: 'Ar-Ge', translations: { en: 'R&D' } }] });
  });

  it('limits: 500 entries, term 100, translation 100, note 200 characters', () => {
    expect(normalizeGlossaryEntries(Array.from({ length: MAX_GLOSSARY_ENTRIES }, (_, i) => ok(`t${i}`))).ok).toBe(true);
    expect(message(Array.from({ length: MAX_GLOSSARY_ENTRIES + 1 }, (_, i) => ok(`t${i}`)))).toContain('500');
    expect(normalizeGlossaryEntries([ok('a'.repeat(MAX_GLOSSARY_TERM_LENGTH))]).ok).toBe(true);
    expect(message([ok('a'.repeat(MAX_GLOSSARY_TERM_LENGTH + 1))])).toContain('term');
    expect(message([ok('a', { translations: { en: 'b'.repeat(MAX_GLOSSARY_TERM_LENGTH + 1) } })])).toContain('translations.en');
    expect(normalizeGlossaryEntries([ok('a', { note: 'n'.repeat(MAX_GLOSSARY_NOTE_LENGTH) })]).ok).toBe(true);
    expect(message([ok('a', { note: 'n'.repeat(MAX_GLOSSARY_NOTE_LENGTH + 1) })])).toContain('note');
  });

  it('counts code points, not UTF-16 units', () => {
    expect(normalizeGlossaryEntries([ok('😀'.repeat(MAX_GLOSSARY_TERM_LENGTH))]).ok).toBe(true);
  });

  it('terms are unique after folding (İstanbul = istanbul = ISTANBUL)', () => {
    expect(termKey('İstanbul')).toBe(termKey('ISTANBUL'));
    expect(message([ok('İstanbul'), ok('istanbul')])).toBe('entries[1].term is a duplicate of an earlier entry.');
  });

  it('an entry needs a translation or doNotTranslate', () => {
    expect(message([{ term: 'a', translations: {} }])).toBe('entries[0] needs a translation or doNotTranslate.');
    expect(normalizeGlossaryEntries([{ term: 'a', doNotTranslate: true }]).ok).toBe(true);
  });

  it.each([
    ['not an array', {}],
    ['an entry that is not an object', ['x']],
    ['an unknown field', [ok('a', { color: 'red' })]],
    ['a non-string term', [{ term: 5, translations: { en: 'x' } }]],
    ['an empty term', [ok('   ')]],
    ['a control character', [ok('a\u0007b')]],
    ['a line break in a term', [ok('a\nb')]],
    ['a bidi control character', [ok('a‮b')]],
    ['an invisible format character', [ok('a​b')]],
    ['an unsupported language key', [{ term: 'a', translations: { xx: 'b' } }]],
    ['a non-string translation', [{ term: 'a', translations: { en: 3 } }]],
    ['translations that are not an object', [{ term: 'a', translations: ['b'] }]],
    ['a non-boolean doNotTranslate', [ok('a', { doNotTranslate: 'yes' })]],
    ['a non-string note', [ok('a', { note: 5 })]],
  ])('rejects %s', (_name, value) => {
    expect(normalizeGlossaryEntries(value).ok).toBe(false);
  });

  it('error messages never echo the content', () => {
    for (const value of [[ok('secret-term\u0007')], [ok('a', { note: 'secret-note'.padEnd(300, 'x') })], [ok('secret'), ok('SECRET')]]) {
      expect(message(value)).not.toMatch(/secret/i);
    }
  });
});

describe('glossary name', () => {
  it('1 to 80 characters, one line', () => {
    expect(normalizeGlossaryName('  Ürün   terimleri ')).toEqual({ ok: true, value: 'Ürün terimleri' });
    expect(normalizeGlossaryName('a'.repeat(MAX_GLOSSARY_NAME_LENGTH)).ok).toBe(true);
    for (const bad of ['', '   ', 'a'.repeat(MAX_GLOSSARY_NAME_LENGTH + 1), 'a\nb', 5, null, undefined]) {
      expect(normalizeGlossaryName(bad).ok).toBe(false);
    }
  });
});
