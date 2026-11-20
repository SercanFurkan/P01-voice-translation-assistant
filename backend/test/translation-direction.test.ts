import { describe, expect, it } from 'vitest';
import { planTranslation } from '../src/session/translation-direction';

const bi = { sourceLanguage: 'tr', targetLanguage: 'en', bidirectional: true } as const;
const one = { ...bi, bidirectional: false } as const;

describe('planTranslation', () => {
  it('bidirectional: source language -> target', () => {
    expect(planTranslation('tr', bi)).toEqual({ sourceLanguage: 'tr', targetLanguage: 'en' });
  });
  it('bidirectional: target language -> source', () => {
    expect(planTranslation('en', bi)).toEqual({ sourceLanguage: 'en', targetLanguage: 'tr' });
  });
  it('unknown language -> target with null source (both modes)', () => {
    expect(planTranslation(null, bi)).toEqual({ sourceLanguage: null, targetLanguage: 'en' });
    expect(planTranslation(null, one)).toEqual({ sourceLanguage: null, targetLanguage: 'en' });
  });
  it('a third language -> target, keeping the detected language as hint', () => {
    expect(planTranslation('de', bi)).toEqual({ sourceLanguage: 'de', targetLanguage: 'en' });
  });
  it('one-way: target language is skipped, others go to the target', () => {
    expect(planTranslation('en', one)).toBeNull();
    expect(planTranslation('tr', one)).toEqual({ sourceLanguage: 'tr', targetLanguage: 'en' });
  });
});
