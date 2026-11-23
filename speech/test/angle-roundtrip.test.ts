import { describe, expect, it } from 'vitest';
import type { LiveNotesRequest, TranscriptSegment, TranslationRequest } from '@p01/shared';
import { ANGLE_ESCAPE_NOTE, unescapeAngles, unescapeAnglesDeep } from '../src/notes/compact';
import { parseJsonLoose } from '../src/notes/json';
import { ClaudeLiveNotesUpdater } from '../src/notes/claude-live-notes';
import type { LiveNotesClient } from '../src/notes/claude-live-notes';
import { buildFinalSystemPrompt } from '../src/notes/prompt-final';
import { buildLiveSystemPrompt } from '../src/notes/prompt-live';
import { ClaudeTranslator } from '../src/translate/claude-translator';
import { buildSystemPrompt } from '../src/translate/prompt';
import { createFakeClient } from './helpers/fake-anthropic';
import { createFakeCreateClient } from './helpers/fake-notes-client';

describe('unescapeAngles', () => {
  it('reverses only &lt; and &gt;; plain text and & stay unchanged', () => {
    expect(unescapeAngles('x &lt; 5 &amp;&amp; y &gt; 2')).toBe('x < 5 &amp;&amp; y > 2');
    expect(unescapeAngles('plain text, R&D')).toBe('plain text, R&D');
  });
  it('deep-unescapes string values but not keys or non-strings', () => {
    expect(unescapeAnglesDeep({ 'a&lt;': ['&lt;b&gt;', 3, null, { c: '&gt;' }] })).toEqual({ 'a&lt;': ['<b>', 3, null, { c: '>' }] });
  });
  it('parseJsonLoose unescapes parsed strings', () => {
    expect(parseJsonLoose('{"t":"x &lt; 5"}')).toEqual({ t: 'x < 5' });
  });
});

describe('system prompts explain the entities', () => {
  it('translator, final and live prompts contain the note', () => {
    for (const p of [buildSystemPrompt('en', 'tr'), buildFinalSystemPrompt('en'), buildLiveSystemPrompt('en')]) {
      expect(p).toContain(ANGLE_ESCAPE_NOTE);
    }
  });
});

describe('translator round trip', () => {
  const REQ: TranslationRequest = { segmentId: 's1', text: 'x < 5', sourceLanguage: 'en', targetLanguage: 'tr', context: [{ text: 'a > b', language: 'en' }] };

  it('escapes the prompt and unescapes the final text and partials', async () => {
    const { client, calls } = createFakeClient([{ deltas: ['x &l', 't; 5'] }]);
    const partials: string[] = [];
    const res = await new ClaudeTranslator({ client }).translate(REQ, { onPartial: (t) => partials.push(t) });
    const msg = calls[0]?.body.messages[0]?.content ?? '';
    expect(msg).toContain('x &lt; 5');
    expect(msg).toContain('a &gt; b');
    expect(msg).not.toContain('x < 5');
    expect(res.text).toBe('x < 5');
    expect(partials.at(-1)).toBe('x < 5');
  });

  it('plain text stays unchanged', async () => {
    const { client } = createFakeClient([{ deltas: ['Merhaba dünya.'] }]);
    expect((await new ClaudeTranslator({ client }).translate(REQ)).text).toBe('Merhaba dünya.');
  });
});

describe('live notes round trip', () => {
  const seg: TranscriptSegment = {
    id: 'seg-0', index: 0, text: 'x < 5', language: 'en', startMs: 0, endMs: 900, source: 'mixed',
    translation: { language: 'tr', text: 'x', status: 'done' } as TranscriptSegment['translation'],
    finalizedAt: '2026-11-20T10:00:00.000Z',
  };
  const request: LiveNotesRequest = {
    sessionId: 's1', language: 'en', previous: null, segments: [seg], startedAt: '2026-11-20T14:03:00.000Z',
    config: { sourceLanguage: 'en', targetLanguage: 'tr', bidirectional: true, notesLanguages: ['en'], audioSources: ['mic'], translatePartials: false, liveNotes: true },
  };

  it('escapes the prompt and unescapes every string field of the notes', async () => {
    const reply = JSON.stringify({
      title: 'Limit &lt; 5', overview: 'x &lt; 5 &amp; more',
      keyPoints: [{ text: 'a &gt; b', src: [0] }], decisions: [],
      actionItems: [{ owner: null, task: 'keep &lt;5', due: null, src: [0] }], openQuestions: [],
    });
    const { client, calls } = createFakeCreateClient([{ text: reply }]);
    const notes = await new ClaudeLiveNotesUpdater({ client: client as unknown as LiveNotesClient }).update(request);
    expect(calls[0]?.body.messages[0].content).toContain('(en) x &lt; 5');
    expect(notes.title).toBe('Limit < 5');
    expect(notes.overview).toBe('x < 5 &amp; more');
    expect(notes.keyPoints[0]?.text).toBe('a > b');
    expect(notes.actionItems[0]?.task).toBe('keep <5');
  });
});
