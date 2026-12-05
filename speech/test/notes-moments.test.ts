import { describe, expect, it } from 'vitest';
import { ClaudeLiveNotesUpdater, type LiveNotesClient } from '../src/notes/claude-live-notes';
import { ClaudeNotesGenerator, type NotesGeneratorClient } from '../src/notes/claude-notes-generator';
import { createFakeCreateClient, createFakeStreamClient } from './helpers/fake-notes-client';
import { MAX_MOMENTS, MOMENT_MERGE_WINDOW_MS, type MeetingNotes, type NotesRequest, type TranscriptSegment } from '@p01/shared';
import { flattenNotes, rebuildNotes } from '../src/notes/flatten';
import { MockLiveNotesUpdater } from '../src/notes/mock-live-notes';
import { MockNotesGenerator } from '../src/notes/mock-notes-generator';
import { previousNotesForModel } from '../src/notes/prompt-live';
import { validateNotesBody } from '../src/notes/validate';

/** Line i starts at i * 4000 ms (line 0 at 1000 ms). */
const seg = (i: number): TranscriptSegment => ({
  id: `seg-${i}`,
  index: i,
  text: `Line ${i}.`,
  language: 'en',
  startMs: i === 0 ? 1000 : i * 4000,
  endMs: i * 4000 + 3000,
  source: 'mic',
  translation: null,
  finalizedAt: '2026-11-20T10:00:00.000Z',
});
const SEGMENTS = Array.from({ length: 40 }, (_, i) => seg(i));

const body = (moments: unknown) => ({ title: 'T', overview: 'O', keywords: [], keyPoints: [], decisions: [], actionItems: [], openQuestions: [], moments });
const moments = (value: unknown, kind: 'final' | 'live' = 'final') => validateNotesBody(body(value), SEGMENTS, kind, 'en')?.moments;

describe('moments validation (ARCHITECTURE §22.3)', () => {
  it('atMs is the startMs of the FIRST source segment, whatever order the model lists them in', () => {
    expect(moments([{ text: 'Budget approved', kind: 'decision', src: [7, 5, 6] }])).toEqual([
      { text: 'Budget approved', kind: 'decision', atMs: 20_000, sourceSegmentIds: ['seg-5', 'seg-6', 'seg-7'] },
    ]);
    expect(moments([{ text: 'First line', kind: 'key', src: [0] }])![0]!.atMs).toBe(1000);
  });

  it('the model cannot choose the time: extra fields (atMs, startMs) are ignored', () => {
    expect(moments([{ text: 'x', kind: 'key', src: [3], atMs: 999999, startMs: 5 }])![0]!.atMs).toBe(12_000);
  });

  it('unknown source indices are dropped; an item with none left is dropped', () => {
    expect(moments([{ text: 'a', kind: 'key', src: [999, 4, -1, 1.5, '3'] }])).toEqual([{ text: 'a', kind: 'key', atMs: 16_000, sourceSegmentIds: ['seg-4'] }]);
    expect(moments([{ text: 'a', kind: 'key', src: [999] }, { text: 'b', kind: 'key', src: [] }, { text: 'c', kind: 'key' }, { text: 'd', kind: 'key', src: 'seg-1' }])).toBeUndefined();
  });

  it('unknown kinds become key; the model cannot write a bookmark', () => {
    expect(moments([
      { text: 'a', kind: 'bookmark', src: [1] },
      { text: 'b', kind: 'whatever', src: [10] },
      { text: 'c', kind: 5, src: [20] },
      { text: 'd', src: [30] },
    ])!.map((m) => m.kind)).toEqual(['key', 'key', 'key', 'key']);
  });

  it('text is trimmed; empty or non-string text is dropped; junk entries are ignored', () => {
    expect(moments([{ text: '  Hello  ', kind: 'key', src: [2] }, { text: '   ', kind: 'key', src: [3] }, { text: 5, kind: 'key', src: [4] }, null, 'x', []])).toEqual([
      { text: 'Hello', kind: 'key', atMs: 8000, sourceSegmentIds: ['seg-2'] },
    ]);
  });

  it('sorted by atMs, ties keep the model order', () => {
    const out = moments([
      { text: 'late', kind: 'decision', src: [30] },
      { text: 'tie-a', kind: 'question', src: [10] },
      { text: 'early', kind: 'action', src: [2] },
      { text: 'tie-b', kind: 'key', src: [10] },
    ])!;
    expect(out.map((m) => m.text)).toEqual(['early', 'tie-a', 'tie-b', 'late']);
  });

  it('same kind within 10 seconds becomes one moment: earlier text and time, sources united', () => {
    // lines 5 (20 s) and 7 (28 s): 8 s apart; line 9 (36 s) is 8 s after line 7 -> merged into the same chain head? it is 16 s after the head: kept.
    const out = moments([
      { text: 'second', kind: 'decision', src: [7] },
      { text: 'first', kind: 'decision', src: [5, 6] },
      { text: 'third', kind: 'decision', src: [9] },
    ])!;
    expect(out).toEqual([
      { text: 'first', kind: 'decision', atMs: 20_000, sourceSegmentIds: ['seg-5', 'seg-6', 'seg-7'] },
      { text: 'third', kind: 'decision', atMs: 36_000, sourceSegmentIds: ['seg-9'] },
    ]);
  });

  it('united sources are sorted by transcript order, not by the order the moments listed them', () => {
    const out = moments([
      { text: 'first', kind: 'decision', src: [9, 5] },
      { text: 'second', kind: 'decision', src: [7] },
    ])!;
    expect(out).toEqual([{ text: 'first', kind: 'decision', atMs: 20_000, sourceSegmentIds: ['seg-5', 'seg-7', 'seg-9'] }]);
  });

  it('the window is inclusive at exactly 10 s and different kinds never merge', () => {
    expect(MOMENT_MERGE_WINDOW_MS).toBe(10_000);
    const lines = [{ ...seg(1), startMs: 0 }, { ...seg(2), startMs: 10_000 }, { ...seg(3), startMs: 10_001 }];
    const run = (m: unknown) => validateNotesBody(body(m), lines, 'final', 'en')!.moments!;
    expect(run([{ text: 'a', kind: 'key', src: [1] }, { text: 'b', kind: 'key', src: [2] }])).toHaveLength(1);
    expect(run([{ text: 'a', kind: 'key', src: [1] }, { text: 'b', kind: 'key', src: [3] }])).toHaveLength(2);
    expect(run([{ text: 'a', kind: 'key', src: [1] }, { text: 'b', kind: 'decision', src: [2] }])).toHaveLength(2);
  });

  it('caps: 15 final, 8 live; the first ones in model order (most important first) are kept', () => {
    expect(MAX_MOMENTS).toEqual({ final: 15, live: 8 });
    // four kinds in turn: same-kind neighbours are 16 s apart, so nothing merges
    const many = Array.from({ length: 30 }, (_, i) => ({ text: `m${i}`, kind: ['decision', 'action', 'question', 'key'][i % 4], src: [i] }));
    const final = moments(many)!;
    expect(final).toHaveLength(15);
    expect(final.map((m) => m.text)).toEqual(many.slice(0, 15).map((m) => m.text));
    expect(moments(many, 'live')).toHaveLength(8);
  });

  it('absent, empty or malformed moments leave the field out (legacy and old model output)', () => {
    const noMoments = validateNotesBody({ title: 'T', overview: 'O' }, SEGMENTS, 'final', 'en')!;
    expect('moments' in noMoments).toBe(false);
    expect('moments' in validateNotesBody(body([]), SEGMENTS, 'final', 'en')!).toBe(false);
    expect('moments' in validateNotesBody(body('nope'), SEGMENTS, 'final', 'en')!).toBe(false);
    expect('moments' in validateNotesBody(body({ a: 1 }), SEGMENTS, 'final', 'en')!).toBe(false);
  });
});

const NOTES: MeetingNotes = {
  sessionId: 's1',
  kind: 'final',
  language: 'tr',
  origin: 'generated',
  translatedFrom: null,
  title: 'Başlık',
  overview: 'Özet.',
  keyPoints: [{ text: 'Nokta', sourceSegmentIds: ['a'] }],
  decisions: [],
  actionItems: [],
  openQuestions: [],
  moments: [
    { text: 'Bütçe onaylandı', kind: 'decision', atMs: 61_000, sourceSegmentIds: ['a', 'b'] },
    { text: 'Cuma teslim mi?', kind: 'question', atMs: 90_500, sourceSegmentIds: ['c'] },
  ],
  coveredSegmentCount: 3,
  generatedAt: '2026-11-20T14:45:00.000Z',
  model: 'opus',
};

describe('moments in notes translation', () => {
  it('flatten adds mo.N with the text only', () => {
    const items = flattenNotes(NOTES).filter((i) => i.k.startsWith('mo.'));
    expect(items).toEqual([{ k: 'mo.0', t: 'Bütçe onaylandı' }, { k: 'mo.1', t: 'Cuma teslim mi?' }]);
    expect(flattenNotes({ ...NOTES, moments: undefined }).some((i) => i.k.startsWith('mo.'))).toBe(false);
  });

  it('rebuild keeps atMs, kind and ids and replaces the text; a missing translation keeps the source text', () => {
    const result = rebuildNotes(NOTES, [{ k: 'mo.0', t: ' Budget approved ' }]);
    expect(result.notes.moments).toEqual([
      { text: 'Budget approved', kind: 'decision', atMs: 61_000, sourceSegmentIds: ['a', 'b'] },
      { text: 'Cuma teslim mi?', kind: 'question', atMs: 90_500, sourceSegmentIds: ['c'] },
    ]);
    expect(result.sent).toBe(flattenNotes(NOTES).length);
    expect(result.missing).toBe(flattenNotes(NOTES).length - 1);
  });

  it('notes without moments rebuild without the field', () => {
    expect('moments' in rebuildNotes({ ...NOTES, moments: undefined }, []).notes).toBe(false);
  });

  it('the rebuilt moments are copies (no shared arrays with the source)', () => {
    const { notes } = rebuildNotes(NOTES, []);
    notes.moments![0]!.sourceSegmentIds.push('x');
    expect(NOTES.moments![0]!.sourceSegmentIds).toEqual(['a', 'b']);
  });
});

describe('the previous live draft as the model sees it', () => {
  it('moments go back as {text, kind, src indices}; bookmark moments stay out', () => {
    const previous: MeetingNotes = {
      ...NOTES,
      kind: 'live',
      moments: [
        { text: 'm1', kind: 'decision', atMs: 12_000, sourceSegmentIds: ['seg-3', 'seg-4'] },
        { text: 'mine', kind: 'bookmark', atMs: 20_000, sourceSegmentIds: ['seg-5'] },
      ],
    };
    const sent = previousNotesForModel(previous, SEGMENTS) as { moments: unknown };
    expect(sent.moments).toEqual([{ text: 'm1', kind: 'decision', src: [3, 4] }]);
  });
});

describe('mock generators return moments', () => {
  const request = (n: number): NotesRequest => ({
    sessionId: 's1',
    language: 'en',
    config: { sourceLanguage: 'tr', targetLanguage: 'en', bidirectional: true, notesLanguages: ['en'], audioSources: ['mic'], translatePartials: false, liveNotes: true },
    segments: SEGMENTS.slice(0, n),
    startedAt: '2026-11-20T14:00:00.000Z',
    endedAt: '2026-11-20T14:30:00.000Z',
  });

  it('final: at least one moment, time from the segment, a valid kind, sources that exist', async () => {
    for (const n of [1, 2, 6]) {
      const notes = await new MockNotesGenerator().generate(request(n));
      expect(notes.moments!.length).toBeGreaterThanOrEqual(1);
      const ids = new Set(request(n).segments.map((s) => s.id));
      for (const m of notes.moments!) {
        expect(m.sourceSegmentIds.every((id) => ids.has(id))).toBe(true);
        expect(m.atMs).toBe(SEGMENTS.find((s) => s.id === m.sourceSegmentIds[0])!.startMs);
      }
    }
    expect((await new MockNotesGenerator().generate(request(1))).moments).toHaveLength(1);
    expect((await new MockNotesGenerator().generate(request(5))).moments).toHaveLength(2);
  });

  it('live: at least one moment once there is a segment', async () => {
    const notes = await new MockLiveNotesUpdater().update({ ...request(3), previous: null });
    expect(notes.moments!.length).toBeGreaterThanOrEqual(1);
    expect(notes.moments![0]).toMatchObject({ kind: 'key', atMs: 1000, sourceSegmentIds: ['seg-0'] });
  });
});

describe('through the Claude generators', () => {
  const MODEL_OUTPUT = JSON.stringify({
    title: 'T',
    overview: 'O',
    keywords: [],
    keyPoints: [],
    decisions: [],
    actionItems: [],
    openQuestions: [],
    moments: [
      { text: 'Price fixed at 49', kind: 'decision', src: [5, 4] },
      { text: 'Unknown line', kind: 'key', src: [900] },
      { text: 'Who owns docs?', kind: 'question', src: [2] },
    ],
  });
  const REQ: NotesRequest = {
    sessionId: 's1',
    language: 'en',
    config: { sourceLanguage: 'en', targetLanguage: 'tr', bidirectional: true, notesLanguages: ['en'], audioSources: ['mic'], translatePartials: false, liveNotes: true },
    segments: SEGMENTS.slice(0, 8),
    startedAt: '2026-11-20T14:00:00.000Z',
    endedAt: '2026-11-20T14:30:00.000Z',
  };

  it('final notes: validated moments come out sorted with times from the transcript', async () => {
    const { client } = createFakeStreamClient([{ text: MODEL_OUTPUT }]);
    const notes = await new ClaudeNotesGenerator({ client: client as unknown as NotesGeneratorClient, retryBackoffMs: 5, timeoutMs: 500 }).generate(REQ);
    expect(notes.moments).toEqual([
      { text: 'Who owns docs?', kind: 'question', atMs: 8000, sourceSegmentIds: ['seg-2'] },
      { text: 'Price fixed at 49', kind: 'decision', atMs: 16_000, sourceSegmentIds: ['seg-4', 'seg-5'] },
    ]);
  });

  it('live notes: same validation, cap 8', async () => {
    const many = JSON.stringify({ ...JSON.parse(MODEL_OUTPUT), moments: Array.from({ length: 12 }, (_, i) => ({ text: `m${i}`, kind: ['decision', 'action', 'question', 'key'][i % 4], src: [i] })) });
    const { client } = createFakeCreateClient([{ text: many }]);
    const notes = await new ClaudeLiveNotesUpdater({ client: client as unknown as LiveNotesClient, retryBackoffMs: 5, timeoutMs: 500 } as never).update({ ...REQ, segments: SEGMENTS.slice(0, 14), previous: null });
    expect(notes.moments).toHaveLength(8);
  });

  it('output without a moments key (an older model answer) still gives valid notes without the field', async () => {
    const { moments: _drop, ...older } = JSON.parse(MODEL_OUTPUT);
    const { client } = createFakeStreamClient([{ text: JSON.stringify(older) }]);
    const notes = await new ClaudeNotesGenerator({ client: client as unknown as NotesGeneratorClient, retryBackoffMs: 5, timeoutMs: 500 }).generate(REQ);
    expect('moments' in notes).toBe(false);
  });
});
