import { describe, expect, it } from 'vitest';
import type { TranscriptSegment } from '@p01/shared';
import { NOTES_JSON_SCHEMA } from '../src/notes/schema';
import { parseJsonLoose } from '../src/notes/json';
import { NOTES_CAPS, fallbackTitle, validateNotesBody } from '../src/notes/validate';

function seg(index: number): TranscriptSegment {
  return {
    id: `id-${index}`,
    index,
    text: `t${index}`,
    language: 'en',
    startMs: 0,
    endMs: 1,
    source: 'mixed',
    translation: null,
    finalizedAt: '2026-11-20T10:00:00.000Z',
  };
}
// Indices deliberately not equal to array positions (e.g. only a tail was passed).
const SEGS = [seg(5), seg(6), seg(7), seg(8)];

describe('validateNotesBody', () => {
  it('maps src indices to ids: unknown dropped, deduplicated, ascending', () => {
    const body = validateNotesBody(
      {
        title: ' T ',
        overview: 'O',
        keyPoints: [{ text: ' kp ', src: [8, 5, 5, 99, -1, 6.5, '7', 6] }],
        decisions: [{ text: 'd', src: [7] }],
        actionItems: [{ owner: 'Ayşe', task: 'do', due: '2026-11-27', src: [8, 7] }],
        openQuestions: [{ text: 'q', src: [] }],
      },
      SEGS,
      'final',
      'en',
    );
    expect(body).toEqual({
      title: 'T',
      overview: 'O',
      keyPoints: [{ text: 'kp', sourceSegmentIds: ['id-5', 'id-6', 'id-8'] }],
      decisions: [{ text: 'd', sourceSegmentIds: ['id-7'] }],
      actionItems: [{ owner: 'Ayşe', task: 'do', due: '2026-11-27', sourceSegmentIds: ['id-7', 'id-8'] }],
      openQuestions: [{ text: 'q', sourceSegmentIds: [] }],
    });
  });

  it('drops items with empty text/task or wrong shape and normalizes empty owner/due to null', () => {
    const body = validateNotesBody(
      {
        title: 'T',
        overview: '',
        keyPoints: [{ text: '  ', src: [5] }, 'str', null, { text: 'ok' }],
        decisions: 'nope',
        actionItems: [
          { owner: '', task: '  ', due: null, src: [] },
          { owner: '  ', task: 'x', due: '', src: 'bad' },
        ],
      },
      SEGS,
      'final',
      'en',
    );
    expect(body?.keyPoints).toEqual([{ text: 'ok', sourceSegmentIds: [] }]);
    expect(body?.decisions).toEqual([]);
    expect(body?.actionItems).toEqual([{ owner: null, task: 'x', due: null, sourceSegmentIds: [] }]);
    expect(body?.openQuestions).toEqual([]);
  });

  it('truncates to the caps of each kind', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ text: `i${i}`, src: [] }));
    const actions = (n: number) => Array.from({ length: n }, (_, i) => ({ owner: null, task: `a${i}`, due: null, src: [] }));
    const raw = { title: 'T', overview: 'O', keyPoints: many(50), decisions: many(50), actionItems: actions(50), openQuestions: many(50) };
    for (const kind of ['final', 'live'] as const) {
      const body = validateNotesBody(raw, SEGS, kind, 'en');
      expect(body?.keyPoints).toHaveLength(NOTES_CAPS[kind].keyPoints);
      expect(body?.decisions).toHaveLength(NOTES_CAPS[kind].decisions);
      expect(body?.actionItems).toHaveLength(NOTES_CAPS[kind].actionItems);
      expect(body?.openQuestions).toHaveLength(NOTES_CAPS[kind].openQuestions);
    }
    expect(NOTES_CAPS.final).toEqual({ keyPoints: 12, decisions: 20, actionItems: 30, openQuestions: 12 });
    expect(NOTES_CAPS.live).toEqual({ keyPoints: 8, decisions: 10, actionItems: 15, openQuestions: 8 });
  });

  it('applies the caps after dropping invalid items', () => {
    const raw = {
      title: 'T',
      overview: 'O',
      keyPoints: [...Array.from({ length: 5 }, () => ({ text: '' })), ...Array.from({ length: 20 }, (_, i) => ({ text: `k${i}` }))],
    };
    expect(validateNotesBody(raw, SEGS, 'live', 'en')?.keyPoints).toHaveLength(8);
  });

  it('uses a localized title fallback when only the overview is present', () => {
    expect(validateNotesBody({ title: ' ', overview: 'x' }, SEGS, 'final', 'tr')?.title).toBe('Toplantı notları');
    expect(validateNotesBody({ overview: 'x' }, SEGS, 'final', 'en')?.title).toBe('Meeting notes');
    expect(validateNotesBody({ overview: 'x' }, SEGS, 'final', 'de')?.title).toBe('Meeting notes');
    expect(fallbackTitle('tr')).toBe('Toplantı notları');
  });

  it('keeps an empty overview when only the title is present', () => {
    expect(validateNotesBody({ title: 'T' }, SEGS, 'live', 'en')).toMatchObject({ title: 'T', overview: '' });
  });

  it('returns null for non-objects and for no title and no overview', () => {
    for (const v of [null, undefined, 'x', 3, [], { title: '', overview: '  ', keyPoints: [{ text: 'a' }] }]) {
      expect(validateNotesBody(v, SEGS, 'final', 'en')).toBeNull();
    }
  });
});

describe('NOTES_JSON_SCHEMA', () => {
  it('requires every key and forbids extra properties on every object', () => {
    const check = (node: unknown): void => {
      if (typeof node !== 'object' || node === null) return;
      const n = node as Record<string, unknown>;
      if (n.type === 'object') {
        expect(n.additionalProperties).toBe(false);
        expect([...(n.required as string[])].sort()).toEqual(Object.keys(n.properties as object).sort());
      }
      for (const v of Object.values(n)) check(v);
    };
    check(NOTES_JSON_SCHEMA);
    expect(Object.keys(NOTES_JSON_SCHEMA.properties).sort()).toEqual(
      ['actionItems', 'decisions', 'keyPoints', 'keywords', 'moments', 'openQuestions', 'overview', 'title'],
    );
  });
});

describe('parseJsonLoose', () => {
  it('parses plain, fenced and embedded JSON; undefined otherwise', () => {
    expect(parseJsonLoose('{"a":1}')).toEqual({ a: 1 });
    expect(parseJsonLoose('```json\n{"a":2}\n```')).toEqual({ a: 2 });
    expect(parseJsonLoose('Here: {"a":3} done')).toEqual({ a: 3 });
    expect(parseJsonLoose('nothing')).toBeUndefined();
    expect(parseJsonLoose('')).toBeUndefined();
  });
});
