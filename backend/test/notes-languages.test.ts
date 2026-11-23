import type { LanguageCode } from '@p01/shared';
import { describe, expect, it } from 'vitest';
import { bothNotesLanguages, defaultNotesLanguages, resolveNotesLanguages } from '../src/session/notes-languages';

const pair = (sourceLanguage: LanguageCode, targetLanguage: LanguageCode) => ({ sourceLanguage, targetLanguage });

describe('notes languages: default rule table (ARCHITECTURE §12.3)', () => {
  it.each([
    ['tr', 'en', ['tr'], ['tr', 'en']],
    ['en', 'tr', ['tr'], ['tr', 'en']],
    ['de', 'en', ['en'], ['en', 'de']],
    ['en', 'de', ['de'], ['de', 'en']],
    ['fr', 'tr', ['tr'], ['tr', 'fr']],
  ] as const)('%s -> %s: default %j, both %j', (s, t, def, both) => {
    expect(defaultNotesLanguages(pair(s, t))).toEqual(def);
    expect(bothNotesLanguages(pair(s, t))).toEqual(both);
  });
});

describe('resolveNotesLanguages', () => {
  it('omitted or empty -> default rule', () => {
    expect(resolveNotesLanguages(undefined, pair('de', 'en'))).toEqual({ ok: true, languages: ['en'] });
    expect(resolveNotesLanguages([], pair('tr', 'en'))).toEqual({ ok: true, languages: ['tr'] });
  });
  it('keeps the given order (primary first)', () => {
    expect(resolveNotesLanguages(['en', 'tr'], pair('tr', 'en'))).toEqual({ ok: true, languages: ['en', 'tr'] });
    expect(resolveNotesLanguages(['de'], pair('de', 'en'))).toEqual({ ok: true, languages: ['de'] });
  });
  it.each([
    ['unknown code', ['xx']],
    ['neither source nor target', ['fr']],
    ['duplicates', ['en', 'en']],
    ['too many', ['tr', 'en', 'de']],
  ])('rejects: %s', (_n, input) => {
    expect(resolveNotesLanguages(input, pair('tr', 'en'))).toMatchObject({ ok: false });
  });
});
