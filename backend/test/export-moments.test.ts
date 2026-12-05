import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { MeetingNotes, NoteMoment } from '@p01/shared';
import { renderNotesDocument, selectNotes } from '../src/export/notes-md';
import { renderTranscriptMarkdown } from '../src/export/transcript-md';
import { renderTranscriptText } from '../src/export/transcript-txt';
import { READY_INFO, SAMPLE_NOTES_EN, SAMPLE_NOTES_TR, sampleView } from './helpers/sample';

const golden = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const UTC = { timeZone: 'UTC' };

const MOMENTS_TR: NoteMoment[] = [
  { text: 'Testler tamamlandı', kind: 'key', atMs: 5_000, sourceSegmentIds: ['seg-000001'] },
  { text: 'Sürüm 2 cuma günü çıkıyor', kind: 'decision', atMs: 61_000, sourceSegmentIds: ['seg-000003'] },
  { text: 'Kılavuzu güncelle\nbugün bitsin', kind: 'bookmark', atMs: 3_725_000, sourceSegmentIds: ['seg-000004'] },
];
const MOMENTS_EN: NoteMoment[] = [
  { text: 'Tests are complete', kind: 'key', atMs: 5_000, sourceSegmentIds: ['seg-000001'] },
  { text: 'Version 2 ships on Friday', kind: 'decision', atMs: 61_000, sourceSegmentIds: ['seg-000003'] },
  { text: 'Update the guide\ndone today', kind: 'bookmark', atMs: 3_725_000, sourceSegmentIds: ['seg-000004'] },
];
const withMoments = (n: MeetingNotes, moments: NoteMoment[] | undefined): MeetingNotes => ({ ...n, ...(moments ? { moments } : {}) });

const view = (tr: NoteMoment[] | undefined, en: NoteMoment[] | undefined) =>
  sampleView({ notes: structuredClone(READY_INFO), finalNotes: [withMoments(SAMPLE_NOTES_TR, tr), withMoments(SAMPLE_NOTES_EN, en)] });
const trOnly = (moments: NoteMoment[] | undefined) =>
  sampleView({
    config: { ...sampleView().config, notesLanguages: ['tr'] },
    notes: { variants: [READY_INFO.variants[0]!] },
    finalNotes: [withMoments(SAMPLE_NOTES_TR, moments)],
  });

function check(name: string, actual: string): void {
  if (process.env.UPDATE_GOLDEN) writeFileSync(new URL(`./fixtures/${name}`, import.meta.url), actual);
  expect(actual).toBe(golden(name));
}

describe('golden exports with key moments (ARCHITECTURE §22.3)', () => {
  it('notes.md: tr + en, the timeline sits after the key points, a bookmark gets the plain marker', () => {
    const v = view(MOMENTS_TR, MOMENTS_EN);
    check('notes-moments.md', renderNotesDocument(v, selectNotes(v, 'all')!, UTC));
  });

  it('transcript.md and transcript.txt with notes that have moments', () => {
    const v = view(MOMENTS_TR, MOMENTS_EN);
    check('transcript-moments.md', renderTranscriptMarkdown(v, UTC));
    check('transcript-moments.txt', renderTranscriptText(v, UTC));
  });

  it('the lines carry the time as HH:MM:SS from the meeting start', () => {
    const v = trOnly(MOMENTS_TR);
    const md = renderNotesDocument(v, selectNotes(v, 'all')!, UTC);
    expect(md).toContain('## Önemli anlar\n- 00:00:05 Testler tamamlandı\n- 00:01:01 Sürüm 2 cuma günü çıkıyor\n- 01:02:05 [bookmark] Kılavuzu güncelle bugün bitsin\n\n## Kararlar');
    expect(md.indexOf('## Öne çıkanlar')).toBeLessThan(md.indexOf('## Önemli anlar'));
  });

  it('a bookmark marker is plain text in Markdown and TXT (no emoji, no symbol characters)', () => {
    const v = trOnly(MOMENTS_TR);
    const md = renderNotesDocument(v, selectNotes(v, 'all')!, UTC);
    const txt = renderTranscriptText(v, UTC);
    for (const out of [md, txt]) {
      const line = out.split('\n').find((l) => l.includes('[bookmark]'))!;
      expect(line).toMatch(/^ *- \d\d:\d\d:\d\d \[bookmark\] Kılavuzu güncelle bugün bitsin$/);
      expect(out).not.toMatch(/\p{Extended_Pictographic}/u);
    }
  });

  it('txt: key moments block follows the key points', () => {
    const txt = renderTranscriptText(trOnly(MOMENTS_TR), UTC);
    expect(txt).toContain('Önemli anlar:\n  - 00:00:05 Testler tamamlandı\n');
    expect(txt.indexOf('Öne çıkanlar:')).toBeLessThan(txt.indexOf('Önemli anlar:'));
    expect(txt.indexOf('Önemli anlar:')).toBeLessThan(txt.indexOf('Kararlar:'));
  });

  it('a translated variant keeps the times and the marker of the source', () => {
    const v = view(MOMENTS_TR, MOMENTS_EN);
    const md = renderNotesDocument(v, selectNotes(v, 'en')!, UTC);
    expect(md).toContain('## Key moments\n- 00:00:05 Tests are complete\n- 00:01:01 Version 2 ships on Friday\n- 01:02:05 [bookmark] Update the guide done today\n');
  });
});

describe('notes without moments render exactly as before', () => {
  it('none (empty list) and legacy (field absent) give the existing goldens, with no heading and no "none" line', () => {
    for (const moments of [undefined, [] as NoteMoment[]]) {
      const v = trOnly(moments);
      const md = renderNotesDocument(v, selectNotes(v, 'all')!, UTC);
      expect(md).toBe(golden('notes-tr.md'));
      expect(md).not.toMatch(/Önemli anlar|Key moments/);
      const both = view(moments, moments);
      expect(renderTranscriptMarkdown(both, UTC)).toBe(golden('transcript-with-notes.md'));
      expect(renderTranscriptText(both, UTC)).toBe(golden('transcript-with-notes.txt'));
    }
  });

  it('a legacy notes object (as stored before issue #10) has no moments key and renders', () => {
    const legacy = JSON.parse(JSON.stringify(SAMPLE_NOTES_TR)) as MeetingNotes;
    expect('moments' in legacy).toBe(false);
    const v = sampleView({ config: { ...sampleView().config, notesLanguages: ['tr'] }, notes: { variants: [READY_INFO.variants[0]!] }, finalNotes: [legacy] });
    expect(renderNotesDocument(v, selectNotes(v, 'all')!, UTC)).toBe(golden('notes-tr.md'));
  });
});
