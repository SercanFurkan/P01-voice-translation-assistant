import { describe, expect, it } from 'vitest';
import type { TranscriptSegment } from '@p01/shared';
import { buildCompactTranscript, compactLines, formatCompactLine } from '../src/notes/compact';

function seg(index: number, text: string, language: TranscriptSegment['language'], extra: Partial<TranscriptSegment> = {}): TranscriptSegment {
  return {
    id: `seg-${index}`,
    index,
    text,
    language,
    startMs: index * 1000,
    endMs: index * 1000 + 900,
    source: 'mixed',
    translation: { language: 'en', text: 'SHOULD NOT APPEAR', status: 'done' } as TranscriptSegment['translation'],
    finalizedAt: '2026-11-20T10:00:00.000Z',
    ...extra,
  };
}

const CONFIG = { sourceLanguage: 'tr', targetLanguage: 'en' } as const;

describe('compact transcript', () => {
  it('matches the §12.9 format byte for byte', () => {
    const out = buildCompactTranscript(CONFIG, '2026-11-20T14:03:00.000Z', 'tr', [
      seg(0, 'Merhaba, herkese günaydın.', 'tr'),
      seg(1, "Good morning. Let's start with the launch date.", 'en'),
    ]);
    expect(out).toBe(
      [
        'Meeting date: 2026-11-20',
        'Languages spoken: Turkish, English',
        'Write the notes in: Turkish',
        '<transcript>',
        '[0] (tr) Merhaba, herkese günaydın.',
        "[1] (en) Good morning. Let's start with the launch date.",
        '</transcript>',
      ].join('\n'),
    );
  });

  it('uses (??) for unknown language, collapses whitespace, uses segment.index and omits translations/ids/timestamps', () => {
    const line = formatCompactLine(seg(7, '  hello \n  there\t world  ', null));
    expect(line).toBe('[7] (??) hello there world');
    expect(line).not.toContain('SHOULD NOT APPEAR');
    expect(line).not.toContain('seg-7');
    expect(line).not.toContain('00:');
  });

  it('skips empty and whitespace-only segments but keeps original indices', () => {
    const lines = compactLines([seg(0, 'a', 'en'), seg(1, '   ', 'en'), seg(2, '', 'en'), seg(3, 'b', 'en')]);
    expect(lines).toEqual(['[0] (en) a', '[3] (en) b']);
  });

  it('lists a single spoken language once and names an unlisted language by code', () => {
    const out = buildCompactTranscript({ sourceLanguage: 'de', targetLanguage: 'de' }, '2026-01-02T00:00:00Z', 'de', []);
    expect(out.split('\n').slice(0, 3)).toEqual([
      'Meeting date: 2026-01-02',
      'Languages spoken: German',
      'Write the notes in: German',
    ]);
    expect(out.endsWith('<transcript>\n</transcript>')).toBe(true);
  });
});
