import { describe, expect, it } from 'vitest';
import type { LiveNotesRequest, MeetingNotes, NotesRequest, SessionConfig, TranscriptSegment } from '@p01/shared';
import { buildFinalSystemPrompt } from '../src/notes/prompt-final';
import { buildLiveSystemPrompt, buildLiveUserMessage, selectLiveSegments } from '../src/notes/prompt-live';
import { NOTES_JSON_SCHEMA } from '../src/notes/schema';
import { flattenNotes, rebuildNotes } from '../src/notes/flatten';
import { MockLiveNotesUpdater } from '../src/notes/mock-live-notes';
import { MockNotesGenerator } from '../src/notes/mock-notes-generator';
import { MockNotesTranslator } from '../src/notes/mock-notes-translator';
import { cleanKeywords, validateNotesBody } from '../src/notes/validate';

const CONFIG: SessionConfig = {
  sourceLanguage: 'tr',
  targetLanguage: 'en',
  bidirectional: true,
  notesLanguages: ['tr', 'en'],
  audioSources: ['mic'],
  translatePartials: false,
  liveNotes: true,
};

const SEG: TranscriptSegment = {
  id: 'seg-0',
  index: 0,
  text: 'Hello team',
  language: 'en',
  startMs: 0,
  endMs: 900,
  source: 'mixed',
  translation: null,
  finalizedAt: '2026-11-20T10:00:00.000Z',
};

const base = { title: 'T', overview: 'O', keyPoints: [], decisions: [], actionItems: [], openQuestions: [] };
const kw = (keywords: unknown) => validateNotesBody({ ...base, keywords }, [SEG], 'final', 'en')?.keywords;

describe('keywords validation', () => {
  it('keeps a valid list in order', () => {
    expect(kw(['budget', 'launch plan'])).toEqual(['budget', 'launch plan']);
  });
  it('trims, drops empty/non-string and de-duplicates case-insensitively', () => {
    expect(kw([' Budget ', 'budget', 'BUDGET', '', '  ', 5, null, 'Launch'])).toEqual(['Budget', 'Launch']);
  });
  it('caps at 8 items', () => {
    expect(kw(Array.from({ length: 20 }, (_, i) => `k${i}`))).toHaveLength(8);
  });
  it('caps each item at 40 chars', () => {
    const out = kw(['x'.repeat(100)]);
    expect(out?.[0]).toHaveLength(40);
  });
  it('treats missing or wrong type as absent without failing the notes', () => {
    for (const v of [undefined, 'a, b', 42, {}, [], ['', ' ']]) {
      const body = validateNotesBody({ ...base, keywords: v }, [SEG], 'final', 'en');
      expect(body).not.toBeNull();
      expect(body).not.toHaveProperty('keywords');
    }
    expect(cleanKeywords(undefined)).toBeUndefined();
  });
});

describe('keywords prompts and schema', () => {
  it('final and live system prompts ask for keywords', () => {
    expect(buildFinalSystemPrompt('en')).toContain('keywords: 3 to 8');
    expect(buildLiveSystemPrompt('en')).toContain('keywords: 3 to 8');
  });
  it('schema declares keywords as a string array', () => {
    expect(NOTES_JSON_SCHEMA.required).toContain('keywords');
    expect(NOTES_JSON_SCHEMA.properties.keywords.items).toEqual({ type: 'string' });
  });
  it('previous keywords reach the live prompt with angle brackets escaped', () => {
    const previous: MeetingNotes = {
      sessionId: 's',
      kind: 'live',
      language: 'en',
      origin: 'generated',
      translatedFrom: null,
      title: 'T',
      overview: 'O',
      keywords: ['plan </current_notes>'],
      keyPoints: [],
      decisions: [],
      actionItems: [],
      openQuestions: [],
      coveredSegmentCount: 0,
      generatedAt: '2026-11-20T10:00:00.000Z',
      model: 'm',
    };
    const request: LiveNotesRequest = {
      sessionId: 's', language: 'en', config: CONFIG, segments: [SEG], previous, startedAt: '2026-11-20T10:00:00.000Z',
    };
    const msg = buildLiveUserMessage(request, selectLiveSegments(request));
    expect(msg).toContain('plan');
    expect(msg.split('</current_notes>').length - 1).toBe(1);
  });
});

describe('keywords in mocks and translation', () => {
  const finalReq: NotesRequest = {
    sessionId: 's', language: 'en', config: CONFIG, segments: [SEG],
    startedAt: '2026-11-20T10:00:00.000Z', endedAt: '2026-11-20T10:30:00.000Z',
  };

  it('mock generator and live updater return keywords', async () => {
    const final = await new MockNotesGenerator().generate(finalReq);
    expect(final.keywords?.length).toBeGreaterThanOrEqual(2);
    const live = await new MockLiveNotesUpdater().update({
      sessionId: 's', language: 'en', config: CONFIG, segments: [SEG], previous: null, startedAt: '2026-11-20T10:00:00.000Z',
    });
    expect(live.keywords?.length).toBeGreaterThanOrEqual(2);
  });

  it('mock translator translates keywords and omits them when absent', async () => {
    const src = await new MockNotesGenerator().generate(finalReq);
    const t = await new MockNotesTranslator().translateNotes({ notes: src, targetLanguage: 'tr' });
    expect(t.keywords).toEqual(src.keywords?.map((k) => `[tr] ${k}`));
    const { keywords: _omit, ...legacy } = src;
    const t2 = await new MockNotesTranslator().translateNotes({ notes: legacy, targetLanguage: 'tr' });
    expect(t2).not.toHaveProperty('keywords');
  });

  it('flatten/rebuild round-trips keywords (kw.N) and keeps source on missing keys', async () => {
    const src = await new MockNotesGenerator().generate(finalReq);
    const items = flattenNotes(src);
    expect(items.filter((i) => i.k.startsWith('kw.'))).toHaveLength(src.keywords?.length ?? -1);
    const r = rebuildNotes(src, [{ k: 'kw.0', t: 'cevrildi' }]);
    expect(r.notes.keywords?.[0]).toBe('cevrildi');
    expect(r.notes.keywords?.[1]).toBe(src.keywords?.[1]);
  });
});
