import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { formatClock, formatDateTime, languagePair, summaryFilename, transcriptFilename } from '../src/export/format';
import { renderSummaryDocument } from '../src/export/summary-md';
import { renderTranscriptMarkdown } from '../src/export/transcript-md';
import { renderTranscriptText } from '../src/export/transcript-txt';
import { SAMPLE_ID, SAMPLE_SUMMARY, sampleView } from './helpers/sample';

const golden = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const UTC = { timeZone: 'UTC' };

describe('golden files', () => {
  it('transcript.md without summary (done / failed / skipped / pending / unknown language)', () => {
    expect(renderTranscriptMarkdown(sampleView(), UTC)).toBe(golden('transcript.md'));
  });
  it('transcript.md with summary section', () => {
    expect(renderTranscriptMarkdown(sampleView({ summary: SAMPLE_SUMMARY, summaryStatus: 'ready' }), UTC)).toBe(
      golden('transcript-with-summary.md'),
    );
  });
  it('transcript.txt without and with summary', () => {
    expect(renderTranscriptText(sampleView(), UTC)).toBe(golden('transcript.txt'));
    expect(renderTranscriptText(sampleView({ summary: SAMPLE_SUMMARY, summaryStatus: 'ready' }), UTC)).toBe(
      golden('transcript-with-summary.txt'),
    );
  });
  it('summary.md', () => {
    expect(renderSummaryDocument(SAMPLE_SUMMARY, UTC)).toBe(golden('summary.md'));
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

  it('summary with no decisions or actions says so', () => {
    const md = renderSummaryDocument({ ...SAMPLE_SUMMARY, decisions: [], actionItems: [], keyPoints: [] }, UTC);
    expect(md).not.toContain('Key points');
    expect(md.match(/_None\._/g)).toHaveLength(2);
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
    expect(summaryFilename({ startedAt: '2026-11-20T14:03:00.000Z', sessionId: SAMPLE_ID }, UTC)).toBe('summary-2026-11-20-1403-7f3c9a1b.md');
  });
});
