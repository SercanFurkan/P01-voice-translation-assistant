import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { SegmentTranslation, TranscriptSegment } from '@p01/shared';
import { buildExportDocument } from '../src/export/doc-model';
import { renderTranscriptMarkdown } from '../src/export/transcript-md';
import { renderTranscriptText } from '../src/export/transcript-txt';
import { SAMPLE_CONFIG, sampleView } from './helpers/sample';

const golden = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const UTC = { timeZone: 'UTC' };

const de = (status: SegmentTranslation['status'], text: string | null): SegmentTranslation => ({ status, language: 'de', text });
const fr = (status: SegmentTranslation['status'], text: string | null): SegmentTranslation => ({ status, language: 'fr', text });

/** The sample segments with extra translations in every state (done, failed, pending, newline in text). */
function withExtras(languages: Array<'de' | 'fr'>) {
  const extras: Array<Record<'de' | 'fr', SegmentTranslation>> = [
    { de: de('done', 'Hallo, guten Morgen allerseits.'), fr: fr('done', 'Bonjour à tous.') },
    { de: de('done', 'Danke, sollen wir anfangen?'), fr: fr('done', 'Merci, on commence ?') },
    { de: de('failed', null), fr: fr('done', 'La traduction de cette phrase a échoué.') },
    { de: de('done', 'Nur Englisch hier.'), fr: fr('pending', null) },
    { de: de('pending', null), fr: fr('done', 'Et ceci attend encore.') },
    { de: de('done', 'Unbekannte Sprache\nzweite Zeile'), fr: fr('done', 'Langue inconnue') },
  ];
  const view = sampleView({ config: { ...SAMPLE_CONFIG, extraTargetLanguages: languages } });
  view.segments.forEach((s: TranscriptSegment, i) => {
    s.extraTranslations = languages.map((l) => extras[i]![l]);
  });
  return view;
}

describe('golden exports with extra target languages (ARCHITECTURE §22.1)', () => {
  it.each([
    ['1 extra', ['de'] as Array<'de' | 'fr'>, 'extra-1'],
    ['2 extras', ['de', 'fr'] as Array<'de' | 'fr'>, 'extra-2'],
  ])('transcript.md and transcript.txt with %s', (_name, languages, key) => {
    const view = withExtras(languages);
    if (process.env.UPDATE_GOLDEN) {
      writeFileSync(new URL(`./fixtures/transcript-${key}.md`, import.meta.url), renderTranscriptMarkdown(view, UTC));
      writeFileSync(new URL(`./fixtures/transcript-${key}.txt`, import.meta.url), renderTranscriptText(view, UTC));
    }
    expect(renderTranscriptMarkdown(view, UTC)).toBe(golden(`transcript-${key}.md`));
    expect(renderTranscriptText(view, UTC)).toBe(golden(`transcript-${key}.txt`));
  });

  it('a session without extras renders exactly as before (existing goldens)', () => {
    expect(renderTranscriptMarkdown(sampleView(), UTC)).toBe(golden('transcript.md'));
    expect(renderTranscriptText(sampleView(), UTC)).toBe(golden('transcript.txt'));
  });
});

describe('monolingual export in an extra language', () => {
  it('uses the translation into that language and keeps originals already in it', () => {
    const view = withExtras(['de', 'fr']);
    const doc = buildExportDocument(view, { lang: 'de', include: ['transcript'] });
    const texts = doc.transcript!.map((e) => e.text);
    expect(texts[0]).toBe('Hallo, guten Morgen allerseits.');
    expect(doc.transcript![0]!.marker).toBe('tr→de');
    expect(texts[2]).toBe('[translation unavailable]');
    expect(texts[4]).toBe('[translation pending]');
  });
});
