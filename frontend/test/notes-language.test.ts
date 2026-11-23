import { describe, expect, it } from 'vitest';
import { defaultNotesLanguage, effectiveNotesChoice, isChoiceValidFor, resolveNotesLanguages } from '../src/state/notes-language';

describe('notes language default rule (ARCHITECTURE §12.3)', () => {
  it.each([
    ['tr', 'en', ['tr'], ['tr', 'en']],
    ['en', 'tr', ['tr'], ['tr', 'en']],
    ['de', 'en', ['en'], ['en', 'de']],
    ['en', 'de', ['de'], ['de', 'en']],
    ['de', 'tr', ['tr'], ['tr', 'de']],
  ] as const)('%s -> %s: default %j, both %j', (source, target, byDefault, both) => {
    expect(resolveNotesLanguages(source, target, null)).toEqual(byDefault);
    expect(resolveNotesLanguages(source, target, 'both')).toEqual(both);
    expect(defaultNotesLanguage(source, target)).toBe(byDefault[0]);
  });

  it('an explicit choice that is in the pair becomes the single primary language', () => {
    expect(resolveNotesLanguages('tr', 'en', 'en')).toEqual(['en']);
    expect(resolveNotesLanguages('tr', 'en', 'tr')).toEqual(['tr']);
  });

  it('a choice outside the pair resets to the default', () => {
    expect(isChoiceValidFor('fr', 'tr', 'en')).toBe(false);
    expect(resolveNotesLanguages('tr', 'en', 'fr')).toEqual(['tr']);
    expect(effectiveNotesChoice('de', 'en', 'fr')).toBe('en');
  });

  it('the effective choice keeps "both"', () => {
    expect(effectiveNotesChoice('tr', 'en', 'both')).toBe('both');
    expect(effectiveNotesChoice('tr', 'en', null)).toBe('tr');
  });
});
