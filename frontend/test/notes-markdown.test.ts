import { describe, expect, it } from 'vitest';
import type { MeetingNotes, TranscriptSegment } from '@p01/shared';
import { buildNotesMarkdown, escapeMarkdown, notesFilename } from '../src/meeting/ended/notes-markdown';
import { notes, notesEn, segment } from './fixtures';

const BS = String.fromCharCode(92);
/** Prefixes every marker character with a backslash. */
const esc = (text: string) => text.replace(/[*_`[\]<>|#-]/g, (c) => BS + c);

const withKeywords: MeetingNotes = { ...notes, keywords: ['lansman', 'bütçe'] };
const seg = (over: Partial<TranscriptSegment> = {}): TranscriptSegment => ({ ...segment(1), ...over });

describe('escapeMarkdown', () => {
  it('escapes inline markers', () => {
    expect(escapeMarkdown('a *b* _c_ `d` [e] <f> | g')).toBe('a ' + esc('*b*') + ' ' + esc('_c_') + ' ' + esc('`d`') + ' ' + esc('[e]') + ' ' + esc('<f>') + ' ' + esc('|') + ' g');
    expect(escapeMarkdown(BS)).toBe(BS + BS);
  });
  it('escapes block markers at the start of a line only', () => {
    expect(escapeMarkdown('# not a heading')).toBe(BS + '# not a heading');
    expect(escapeMarkdown('- not a bullet')).toBe(BS + '- not a bullet');
    expect(escapeMarkdown('1. not a list')).toBe('1' + BS + '. not a list');
    expect(escapeMarkdown('a # b - c')).toBe('a # b - c');
  });
  it('turns line breaks into spaces so one item stays one line', () => {
    expect(escapeMarkdown('one\ntwo\r\nthree')).toBe('one two three');
  });
  it('leaves RTL and other scripts untouched', () => {
    expect(escapeMarkdown('مرحبا بكم في الاجتماع')).toBe('مرحبا بكم في الاجتماع');
    expect(escapeMarkdown('Toplantıya hoş geldiniz')).toBe('Toplantıya hoş geldiniz');
  });
});

describe('buildNotesMarkdown', () => {
  it('writes every section in order', () => {
    const md = buildNotesMarkdown({ notes: withKeywords, segments: [seg({ text: 'Merhaba.', startMs: 65_000 })] });
    const order = ['# Lansman planı', '## Summary', 'Ekip lansman', '**Keywords:**', '## Decisions', '## Action items', '## Key points', '## Open questions', '## Transcript'];
    let last = -1;
    for (const part of order) {
      const at = md.indexOf(part);
      expect(at, part).toBeGreaterThan(last);
      last = at;
    }
  });

  it('uses bullets for key points, decisions and open questions', () => {
    const md = buildNotesMarkdown({ notes, segments: [] });
    expect(md).toContain('- Lansman takvimde');
    expect(md).toContain('1. Lansman 1 Aralık');
    expect(md).toContain('- Kurumsal paket fiyatı ne olacak?');
  });

  it('writes action items as to-dos with who and when', () => {
    const md = buildNotesMarkdown({ notes, segments: [] });
    expect(md).toContain('- [ ] **Ayşe**: Duyuruyu hazırla (due: önümüzdeki cuma)');
    expect(md).toContain('- [ ] Toplantı odasını ayır');
    expect(md).not.toContain('Unassigned');
  });

  it('omits the keywords line when there are none', () => {
    expect(buildNotesMarkdown({ notes, segments: [] })).not.toContain('Keywords');
    expect(buildNotesMarkdown({ notes: { ...notes, keywords: [] }, segments: [] })).not.toContain('Keywords');
    expect(buildNotesMarkdown({ notes: withKeywords, segments: [] })).toContain('**Keywords:** lansman, bütçe');
  });

  it('skips empty sections', () => {
    const md = buildNotesMarkdown({ notes: { ...notes, decisions: [], openQuestions: [], keyPoints: [] }, segments: [] });
    expect(md).not.toContain('## Decisions');
    expect(md).not.toContain('## Open questions');
    expect(md).not.toContain('## Key points');
    expect(md).toContain('## Action items');
  });

  it('still produces a usable page when the notes are missing', () => {
    const md = buildNotesMarkdown({ notes: null, segments: [seg({ text: 'Merhaba.' })] });
    expect(md.startsWith('# Meeting notes')).toBe(true);
    expect(md).toContain('The notes are not ready yet.');
    expect(md).toContain('## Transcript');
    expect(md).toContain('Merhaba.');
  });

  it('collapses the transcript with original and translation', () => {
    const md = buildNotesMarkdown({
      notes,
      segments: [
        seg({ text: 'Merhaba.', startMs: 65_000, translation: { status: 'done', language: 'en', text: 'Hello.' } }),
        seg({ id: 'seg-000002', index: 1, text: 'Skipped one.', startMs: 70_000, translation: { status: 'skipped', language: 'en', text: null } }),
      ],
    });
    expect(md).toContain('<details>');
    expect(md).toContain('<summary>Show the full transcript</summary>');
    expect(md).toContain('**01:05** Merhaba.');
    expect(md).toContain('> Hello.');
    expect(md).toContain('**01:10** Skipped one.');
    expect(md.indexOf('</details>')).toBeGreaterThan(md.indexOf('Skipped one.'));
    expect(md.match(/^> /gm)).toHaveLength(1);
  });

  it('omits the transcript section when there are no segments', () => {
    expect(buildNotesMarkdown({ notes, segments: [] })).not.toContain('## Transcript');
  });

  it('keeps right to left text as written', () => {
    const arabic: MeetingNotes = { ...notes, language: 'ar', title: 'خطة الإطلاق', overview: 'اتفق الفريق على موعد الإطلاق.' };
    const md = buildNotesMarkdown({ notes: arabic, segments: [] });
    expect(md).toContain('# خطة الإطلاق');
    expect(md).toContain('اتفق الفريق على موعد الإطلاق.');
    expect(md).not.toMatch(/[\u200E\u200F\u202A-\u202E]/);
  });

  it('escapes special characters in notes text', () => {
    const tricky: MeetingNotes = {
      ...notes,
      title: 'Q3 *plan* [draft]',
      overview: '# Not a heading',
      decisions: [{ text: 'Use snake_case names', sourceSegmentIds: [] }],
    };
    const md = buildNotesMarkdown({ notes: tricky, segments: [] });
    expect(md).toContain('# Q3 ' + esc('*plan*') + ' ' + esc('[draft]'));
    expect(md).toContain(BS + '# Not a heading');
    expect(md).toContain('1. Use snake' + BS + '_case names');
  });

  it('adds the meeting date under the title when given', () => {
    const md = buildNotesMarkdown({ notes: notesEn, segments: [], date: new Date(2026, 10, 29) });
    expect(md).toContain('29 November 2026');
  });

  it('ends with a single newline', () => {
    const md = buildNotesMarkdown({ notes, segments: [seg()] });
    expect(md.endsWith('\n')).toBe(true);
    expect(md.endsWith('\n\n')).toBe(false);
  });
});

describe('notesFilename', () => {
  it('uses the local date', () => {
    expect(notesFilename(new Date(2026, 10, 5))).toBe('minuvo-notes-2026-11-05.md');
  });
});
