import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { formatClock, formatDateTime, languagePair, notesFilename, transcriptFilename } from '../src/export/format';
import { renderNotesDocument, selectNotes, sourceTimeMs } from '../src/export/notes-md';
import { notesLabels } from '../src/export/notes-labels';
import { renderTranscriptMarkdown } from '../src/export/transcript-md';
import { renderTranscriptText } from '../src/export/transcript-txt';
import { READY_INFO, SAMPLE_ID, SAMPLE_LIVE, SAMPLE_NOTES_EN, SAMPLE_NOTES_TR, sampleView } from './helpers/sample';

const golden = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const UTC = { timeZone: 'UTC' };

/** A session with both variants ready. */
const readyView = (over: Parameters<typeof sampleView>[0] = {}) =>
  sampleView({ notes: structuredClone(READY_INFO), finalNotes: [SAMPLE_NOTES_TR, SAMPLE_NOTES_EN], ...over });
const trOnlyView = () =>
  sampleView({
    config: { ...sampleView().config, notesLanguages: ['tr'] },
    notes: { variants: [READY_INFO.variants[0]!] },
    finalNotes: [SAMPLE_NOTES_TR],
  });
const sel = (v: ReturnType<typeof sampleView>, lang: 'all' | 'tr' | 'en' = 'all') => selectNotes(v, lang)!;

describe('golden files', () => {
  it('transcript.md without notes (done / failed / skipped / pending / unknown language)', () => {
    expect(renderTranscriptMarkdown(sampleView(), UTC)).toBe(golden('transcript.md'));
  });
  it('transcript.md with tr + en notes sections', () => {
    expect(renderTranscriptMarkdown(readyView(), UTC)).toBe(golden('transcript-with-notes.md'));
  });
  it('transcript.txt without and with notes', () => {
    expect(renderTranscriptText(sampleView(), UTC)).toBe(golden('transcript.txt'));
    expect(renderTranscriptText(readyView(), UTC)).toBe(golden('transcript-with-notes.txt'));
  });
  it('notes.md: tr only', () => {
    expect(renderNotesDocument(trOnlyView(), sel(trOnlyView()), UTC)).toBe(golden('notes-tr.md'));
  });
  it('notes.md: tr + en (second block is a translation)', () => {
    expect(renderNotesDocument(readyView(), sel(readyView()), UTC)).toBe(golden('notes-tr-en.md'));
  });
  it('notes.md: draft fallback is clearly labelled', () => {
    const v = sampleView({ liveNotes: SAMPLE_LIVE });
    expect(renderNotesDocument(v, sel(v), UTC)).toBe(golden('notes-draft.md'));
  });
  it('notes.md: empty sections and unknown-language labels (falls back to en)', () => {
    const empty = {
      ...SAMPLE_NOTES_TR,
      language: 'de' as const,
      title: 'Leer',
      overview: '',
      keyPoints: [],
      decisions: [],
      actionItems: [],
      openQuestions: [],
    };
    const v = sampleView({ config: { ...sampleView().config, notesLanguages: ['de'] }, finalNotes: [empty] });
    expect(renderNotesDocument(v, sel(v), UTC)).toBe(golden('notes-empty-de.md'));
  });
});

describe('contract details', () => {
  it('failed translation is "[translation unavailable]" and skipped has no translation line', () => {
    const md = renderTranscriptMarkdown(sampleView(), UTC);
    expect(md).toContain('> **(en)** [translation unavailable]');
    expect(md).toMatch(/Only English here\.\n\n/); // directly followed by the blank line, no "> " line
    const txt = renderTranscriptText(sampleView(), UTC);
    expect(txt).toContain('(en) [translation unavailable]');
    expect(txt).toMatch(/Only English here\.\n\[/);
  });

  it('empty meeting renders a placeholder instead of an empty transcript', () => {
    const md = renderTranscriptMarkdown(sampleView({ segments: [], durationMs: 0 }), UTC);
    expect(md).toContain('## Transcript');
    expect(md).toContain('_No speech was transcribed._');
    expect(renderTranscriptText(sampleView({ segments: [] }), UTC)).toContain('(No speech was transcribed.)');
  });

  it('one-way sessions use an arrow, bidirectional ⇄', () => {
    const cfg = sampleView().config;
    expect(languagePair({ ...cfg, bidirectional: true })).toBe('Türkçe (tr) ⇄ English (en)');
    expect(languagePair({ ...cfg, bidirectional: false })).toBe('Türkçe (tr) → English (en)');
  });

  it('escapes | in table cells, shows Belirtilmedi / Not stated for null owner and due', () => {
    const md = renderNotesDocument(readyView(), sel(readyView()), UTC);
    expect(md).toContain('| Ahmet | Update the docs \\| user guide | 2026-11-27 | 01:02:05 |');
    expect(md).toContain('| Belirtilmedi | Notları gönder | Belirtilmedi |  |');
    expect(md).toContain('| Not stated | Send the notes | Not stated |  |');
  });

  it('item time is the earliest source segment; omitted without resolvable sources', () => {
    const segs = sampleView().segments;
    expect(sourceTimeMs(['seg-000003', 'seg-000001'], segs)).toBe(5_000);
    expect(sourceTimeMs(['seg-999999'], segs)).toBeNull();
    expect(sourceTimeMs([], segs)).toBeNull();
    const md = renderNotesDocument(trOnlyView(), sel(trOnlyView()), UTC);
    expect(md).toContain('- Testler tamamlandı `00:00:05`');
    expect(md).toContain('- Kritik hata yok\n');
  });

  it('labels: tr and en exist, other languages fall back to en', () => {
    expect(notesLabels('tr').keyPoints).toBe('Öne çıkanlar');
    expect(notesLabels('en').keyPoints).toBe('Key points');
    expect(notesLabels('fr')).toBe(notesLabels('en'));
  });

  it('selectNotes: lang filter, draft only when ended and nothing is ready', () => {
    expect(selectNotes(readyView(), 'en')!.notes.map((n) => n.language)).toEqual(['en']);
    expect(selectNotes(readyView(), 'all')!.notes.map((n) => n.language)).toEqual(['tr', 'en']);
    expect(selectNotes(readyView(), 'fr' as never)).toBeNull();
    const draftOnly = sampleView({ liveNotes: SAMPLE_LIVE });
    expect(selectNotes(draftOnly, 'all')).toMatchObject({ draft: true });
    expect(selectNotes(draftOnly, 'tr')).toMatchObject({ draft: true });
    expect(selectNotes(draftOnly, 'en')).toBeNull(); // the draft is primary-language only
    expect(selectNotes({ ...draftOnly, state: 'active' }, 'all')).toBeNull(); // meeting still running
    expect(selectNotes(sampleView(), 'all')).toBeNull();
    // a ready variant hides the draft (even for another language)
    expect(selectNotes(trOnlyView(), 'en')).toBeNull();
  });

  it('formats clock, date and file names', () => {
    expect(formatClock(0)).toBe('00:00:00');
    expect(formatClock(5_999)).toBe('00:00:05');
    expect(formatClock(3_725_000)).toBe('01:02:05');
    expect(formatClock(-5)).toBe('00:00:00');
    expect(formatDateTime('2026-11-20T14:03:59.000Z', 'UTC')).toBe('2026-11-20 14:03');
    expect(formatDateTime('2026-11-20T14:03:00.000Z', 'Europe/Istanbul')).toBe('2026-11-20 17:03');
    expect(formatDateTime('2026-11-20T00:05:00.000Z', 'UTC')).toBe('2026-11-20 00:05');
    expect(transcriptFilename({ startedAt: '2026-11-20T14:03:00.000Z', sessionId: SAMPLE_ID }, 'md', UTC)).toBe('meeting-2026-11-20-1403-7f3c9a1b.md');
    expect(transcriptFilename({ startedAt: '2026-11-20T14:03:00.000Z', sessionId: SAMPLE_ID }, 'txt', UTC)).toBe('meeting-2026-11-20-1403-7f3c9a1b.txt');
    const v = { startedAt: '2026-11-20T14:03:00.000Z', sessionId: SAMPLE_ID };
    expect(notesFilename(v, 'all', UTC)).toBe('notes-2026-11-20-1403-7f3c9a1b.md');
    expect(notesFilename(v, 'en', UTC)).toBe('notes-2026-11-20-1403-7f3c9a1b-en.md');
  });
});
