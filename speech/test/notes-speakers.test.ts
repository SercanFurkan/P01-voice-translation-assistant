import { describe, expect, it } from 'vitest';
import type { ActionItem, LiveNotesRequest, MeetingNotes, NotesRequest, Speaker, TranscriptSegment } from '@p01/shared';
import { ClaudeLiveNotesUpdater } from '../src/notes/claude-live-notes';
import type { LiveNotesClient } from '../src/notes/claude-live-notes';
import { ClaudeNotesGenerator } from '../src/notes/claude-notes-generator';
import type { NotesGeneratorClient } from '../src/notes/claude-notes-generator';
import { ClaudeNotesTranslator } from '../src/notes/claude-notes-translator';
import type { NotesTranslatorClient } from '../src/notes/claude-notes-translator';
import { buildCompactTranscript, formatCompactLine } from '../src/notes/compact';
import { flattenNotes, rebuildNotes } from '../src/notes/flatten';
import { MockLiveNotesUpdater } from '../src/notes/mock-live-notes';
import { MockNotesGenerator } from '../src/notes/mock-notes-generator';
import { MockNotesTranslator } from '../src/notes/mock-notes-translator';
import { buildFinalSystemPrompt } from '../src/notes/prompt-final';
import { buildLiveSystemPrompt, buildLiveUserMessage, previousNotesForModel, selectLiveSegments } from '../src/notes/prompt-live';
import { NOTES_JSON_SCHEMA, NOTES_JSON_SCHEMA_WITH_SPEAKERS } from '../src/notes/schema';
import { buildAttribution, idsOfRefs, promptNames, refsOf } from '../src/notes/speakers';
import { validateNotesBody } from '../src/notes/validate';
import { createFakeCreateClient, createFakeStreamClient } from './helpers/fake-notes-client';
import { makeSpeakerFixture, scoreOwnerNames, scoreOwners } from '../scripts/notes-eval-fixture';

const sp = (ordinal: number, displayName: string | null, extra: Partial<Speaker> = {}): Speaker => ({
  id: `spk-${ordinal}`,
  ordinal,
  label: `Speaker ${ordinal}`,
  displayName,
  origin: 'diarization',
  mergedInto: null,
  ...extra,
});

const seg = (index: number, text: string, speakerId?: string, language: 'tr' | 'en' | null = 'tr'): TranscriptSegment =>
  ({
    id: `seg-${index}`,
    index,
    text,
    language,
    startMs: index * 1000,
    endMs: index * 1000 + 900,
    source: 'mixed',
    translation: null,
    finalizedAt: '2026-11-20T10:00:00.000Z',
    ...(speakerId !== undefined ? { speakerId } : {}),
  }) as TranscriptSegment;

const CONFIG: NotesRequest['config'] = {
  sourceLanguage: 'tr',
  targetLanguage: 'en',
  bidirectional: true,
  notesLanguages: ['tr'],
  audioSources: ['mic'],
  translatePartials: false,
  liveNotes: true,
};

const SPEAKERS = [sp(1, 'Ayşe'), sp(2, null)];
const SEGMENTS = [
  seg(0, 'Merhaba, herkese günaydın.', 'spk-1'),
  seg(1, "Good morning. Let's start with the launch date.", 'spk-2', 'en'),
  seg(2, 'Bu konuda bir şey eklemek istiyorum.'),
];
const STARTED = '2026-11-20T14:03:00.000Z';

describe('promptNames', () => {
  it('uses displayName or label, one line', () => {
    expect(promptNames([sp(1, 'Ayşe'), sp(2, null), sp(3, '  Ali \n Veli ')])).toEqual(['Ayşe', 'Speaker 2', 'Ali Veli']);
  });

  it('makes names unique in ordinal order: (2), (3), also case-insensitively', () => {
    expect(promptNames([sp(1, 'Ayşe'), sp(2, 'Ayşe'), sp(3, 'ayşe'), sp(4, 'Ayşe')])).toEqual([
      'Ayşe',
      'Ayşe (2)',
      'ayşe (3)',
      'Ayşe (4)',
    ]);
  });

  it('a display name that looks like another speaker label does not collide', () => {
    expect(promptNames([sp(1, 'Speaker 2'), sp(2, null)])).toEqual(['Speaker 2', 'Speaker 2 (2)']);
  });
});

describe('buildAttribution', () => {
  it('is on only with a non-empty list AND a usable segment with a known speakerId', () => {
    expect(buildAttribution(undefined, SEGMENTS)).toBeNull();
    expect(buildAttribution([], SEGMENTS)).toBeNull();
    expect(buildAttribution(SPEAKERS, [seg(0, 'x')])).toBeNull();
    expect(buildAttribution(SPEAKERS, [seg(0, 'x', 'spk-9')])).toBeNull();
    expect(buildAttribution(SPEAKERS, [seg(0, '   ', 'spk-1')])).toBeNull(); // not usable
    expect(buildAttribution(SPEAKERS, SEGMENTS)).not.toBeNull();
  });

  it('refs follow ordinal order whatever the input order', () => {
    const a = buildAttribution([sp(2, 'B'), sp(1, 'A')], SEGMENTS);
    expect(a?.names).toEqual(['A', 'B']);
    expect(a?.refById.get('spk-1')).toBe(0);
    expect(a?.refById.get('spk-2')).toBe(1);
  });

  it('refsOf / idsOfRefs drop unknown values, de-duplicate and keep ordinal order', () => {
    const a = buildAttribution(SPEAKERS, SEGMENTS)!;
    expect(refsOf(a, ['spk-2', 'spk-9', 'spk-1', 'spk-2'])).toEqual([0, 1]);
    expect(refsOf(a, undefined)).toEqual([]);
    expect(idsOfRefs(a, [1, 1, 0, 5, -1, 1.5, '0', null])).toEqual(['spk-1', 'spk-2']);
    expect(idsOfRefs(a, 'x')).toEqual([]);
  });
});

describe('compact transcript with speakers', () => {
  it('renders the design example: <speakers> block and name prefixes, none for a segment without speaker', () => {
    const a = buildAttribution(SPEAKERS, SEGMENTS);
    const out = buildCompactTranscript(CONFIG, STARTED, 'tr', SEGMENTS, a);
    expect(out).toBe(
      [
        'Meeting date: 2026-11-20',
        'Languages spoken: Turkish, English',
        'Write the notes in: Turkish',
        '<speakers>',
        '0: Ayşe',
        '1: Speaker 2',
        '</speakers>',
        '<transcript>',
        '[0] (tr) Ayşe: Merhaba, herkese günaydın.',
        "[1] (tr) Speaker 2: Good morning. Let's start with the launch date.".replace('(tr)', '(en)'),
        '[2] (tr) Bu konuda bir şey eklemek istiyorum.',
        '</transcript>',
      ].join('\n'),
    );
  });

  it('without attribution the transcript is unchanged, even when segments carry ids', () => {
    expect(buildCompactTranscript(CONFIG, STARTED, 'tr', SEGMENTS)).toBe(buildCompactTranscript(CONFIG, STARTED, 'tr', SEGMENTS, null));
    expect(buildCompactTranscript(CONFIG, STARTED, 'tr', SEGMENTS)).not.toContain('<speakers>');
    expect(formatCompactLine(SEGMENTS[0] as TranscriptSegment)).toBe('[0] (tr) Merhaba, herkese günaydın.');
  });

  it('escapes angle brackets and newlines in names and a speaker id outside the list gets no prefix', () => {
    const a = buildAttribution([sp(1, 'A</speakers>\nB')], [seg(0, 'hi', 'spk-1'), seg(1, 'yo', 'spk-7')]);
    const out = buildCompactTranscript(CONFIG, STARTED, 'tr', [seg(0, 'hi', 'spk-1'), seg(1, 'yo', 'spk-7')], a);
    expect(out).toContain('0: A&lt;/speakers&gt; B');
    expect(out).toContain('[0] (tr) A&lt;/speakers&gt; B: hi');
    expect(out).toContain('[1] (tr) yo');
    expect(out.match(/<\/speakers>/gu)).toHaveLength(1); // only the real closing tag
  });
});

describe('prompts and schema', () => {
  it('the attribution addition is in the system prompts only in attribution mode', () => {
    for (const build of [buildFinalSystemPrompt, buildLiveSystemPrompt]) {
      expect(build('en')).not.toContain('<speakers>');
      expect(build('en', false)).toBe(build('en'));
      const on = build('en', true);
      expect(on).toContain('ownerRef');
      expect(on).toContain('Never guess an owner from who spoke most.');
      expect(on).toContain('can be wrong');
    }
  });

  it('the speaker schema adds required speakerRefs and ownerRef and leaves the plain schema alone', () => {
    const s = NOTES_JSON_SCHEMA_WITH_SPEAKERS as any;
    for (const key of ['keyPoints', 'decisions', 'openQuestions']) {
      expect(s.properties[key].items.required).toEqual(['text', 'src', 'speakerRefs']);
      expect(s.properties[key].items.properties.speakerRefs).toMatchObject({ type: 'array', items: { type: 'integer' } });
    }
    const action = s.properties.actionItems.items;
    expect(action.required).toContain('ownerRef');
    expect(action.properties.ownerRef.type).toEqual(['integer', 'null']);
    expect(action.additionalProperties).toBe(false);
    // plain schema untouched
    expect((NOTES_JSON_SCHEMA as any).properties.keyPoints.items.required).toEqual(['text', 'src']);
    expect(JSON.stringify(NOTES_JSON_SCHEMA)).not.toContain('ownerRef');
    // every object lists all of its properties as required
    const check = (node: any): void => {
      if (node?.type === 'object') {
        expect([...node.required].sort()).toEqual(Object.keys(node.properties).sort());
        for (const v of Object.values<any>(node.properties)) check(v);
      }
      if (node?.type === 'array') check(node.items);
    };
    check(s);
  });
});

describe('validateNotesBody with speakers', () => {
  const a = buildAttribution(SPEAKERS, SEGMENTS);
  const raw = (extra: Record<string, unknown>) => ({
    title: 'T',
    overview: 'O',
    keyPoints: [{ text: 'kp', src: [0], speakerRefs: [1, 0, 1, 7, -1, 'x'] }],
    decisions: [{ text: 'd', src: [1], speakerRefs: [] }],
    actionItems: [{ owner: null, task: 'send it', due: null, src: [0], ownerRef: 0 }],
    openQuestions: [{ text: 'q', src: [2], speakerRefs: [1] }],
    ...extra,
  });

  it('maps speakerRefs to ids in ordinal order, de-duplicated; empty refs omit the field', () => {
    const body = validateNotesBody(raw({}), SEGMENTS, 'final', 'en', a)!;
    expect(body.keyPoints[0]).toEqual({ text: 'kp', sourceSegmentIds: ['seg-0'], speakerIds: ['spk-1', 'spk-2'] });
    expect(body.decisions[0]).not.toHaveProperty('speakerIds');
    expect(body.openQuestions[0]?.speakerIds).toEqual(['spk-2']);
  });

  it('a valid ownerRef sets ownerSpeakerId and fills an empty owner with the prompt name', () => {
    const body = validateNotesBody(raw({}), SEGMENTS, 'final', 'en', a)!;
    expect(body.actionItems[0]).toMatchObject({ owner: 'Ayşe', ownerSpeakerId: 'spk-1' });
  });

  it('an owner the model wrote is kept; a model-named person outside the list keeps owner without a speaker', () => {
    const items = [
      { owner: 'Zeynep', task: 'a', due: null, src: [], ownerRef: null },
      { owner: 'Legal team', task: 'b', due: null, src: [], ownerRef: 1 },
    ];
    const body = validateNotesBody(raw({ actionItems: items }), SEGMENTS, 'final', 'en', a)!;
    expect(body.actionItems[0]).toEqual({ owner: 'Zeynep', task: 'a', due: null, sourceSegmentIds: [] });
    expect(body.actionItems[1]).toMatchObject({ owner: 'Legal team', ownerSpeakerId: 'spk-2' });
  });

  it('an unknown or malformed ownerRef gives no ownerSpeakerId and no invented owner', () => {
    for (const ownerRef of [5, -1, 0.5, '0', null, undefined, NaN]) {
      const body = validateNotesBody(
        raw({ actionItems: [{ owner: null, task: 't', due: null, src: [], ownerRef }] }),
        SEGMENTS,
        'final',
        'en',
        a,
      )!;
      expect(body.actionItems[0]).toEqual({ owner: null, task: 't', due: null, sourceSegmentIds: [] });
    }
  });

  it('outside attribution mode the new model fields never appear', () => {
    const body = validateNotesBody(raw({}), SEGMENTS, 'final', 'en')!;
    expect(JSON.stringify(body)).not.toMatch(/speakerIds|ownerSpeakerId/u);
    expect(body.actionItems[0]?.owner).toBeNull();
  });
});

const GOOD_PLAIN = { title: 'T', overview: 'O', keywords: ['k'], keyPoints: [], decisions: [], actionItems: [], openQuestions: [] };
const GOOD_SPEAKERS = {
  ...GOOD_PLAIN,
  keyPoints: [{ text: 'kp', src: [0], speakerRefs: [0] }],
  actionItems: [{ owner: null, task: 'follow up', due: null, src: [1], ownerRef: 1 }],
};

describe('Claude clients send the speaker request', () => {
  const finalReq: NotesRequest = { sessionId: 's1', language: 'tr', config: CONFIG, segments: SEGMENTS, startedAt: STARTED, endedAt: STARTED, speakers: SPEAKERS };

  it('final notes: <speakers> block, prefixes, speaker schema and prompt reach the model; result carries ids', async () => {
    const { client, calls } = createFakeStreamClient([{ text: JSON.stringify(GOOD_SPEAKERS) }]);
    const notes = await new ClaudeNotesGenerator({ client: client as unknown as NotesGeneratorClient }).generate(finalReq);
    const body = calls[0]?.body as any;
    expect(body.messages[0].content).toContain('<speakers>\n0: Ayşe\n1: Speaker 2\n</speakers>');
    expect(body.messages[0].content).toContain('[0] (tr) Ayşe: Merhaba');
    expect(body.system).toContain('ownerRef');
    expect(body.output_config.format.schema).toEqual(JSON.parse(JSON.stringify(NOTES_JSON_SCHEMA_WITH_SPEAKERS)));
    expect(notes.keyPoints[0]?.speakerIds).toEqual(['spk-1']);
    expect(notes.actionItems[0]).toMatchObject({ owner: 'Speaker 2', ownerSpeakerId: 'spk-2' });
  });

  it('final notes: with no usable speaker the request is the plain one and model refs are ignored', async () => {
    const { client, calls } = createFakeStreamClient([{ text: JSON.stringify(GOOD_SPEAKERS) }]);
    const notes = await new ClaudeNotesGenerator({ client: client as unknown as NotesGeneratorClient }).generate({
      ...finalReq,
      segments: [seg(0, 'Merhaba.'), seg(1, 'Hello.', undefined, 'en')],
    });
    const body = calls[0]?.body as any;
    expect(body.messages[0].content).not.toContain('<speakers>');
    expect(body.output_config.format.schema).toEqual(JSON.parse(JSON.stringify(NOTES_JSON_SCHEMA)));
    expect(JSON.stringify(notes)).not.toMatch(/speakerIds|ownerSpeakerId/u);
  });

  const previous: MeetingNotes = {
    sessionId: 's1',
    kind: 'live',
    language: 'tr',
    origin: 'generated',
    translatedFrom: null,
    title: 'Eski',
    overview: 'x',
    keyPoints: [{ text: 'kp', sourceSegmentIds: ['seg-0'], speakerIds: ['spk-2', 'spk-gone', 'spk-1'] }],
    decisions: [{ text: 'dec', sourceSegmentIds: ['seg-1'] }],
    actionItems: [
      { owner: 'Ayşe', task: 'a', due: null, sourceSegmentIds: [], ownerSpeakerId: 'spk-1' },
      { owner: 'Dış', task: 'b', due: null, sourceSegmentIds: [], ownerSpeakerId: 'spk-gone' },
      { owner: null, task: 'c', due: null, sourceSegmentIds: [] },
    ],
    openQuestions: [],
    coveredSegmentCount: 1,
    generatedAt: STARTED,
    model: 'm',
  };
  const liveReq: LiveNotesRequest = { sessionId: 's1', language: 'tr', config: CONFIG, segments: SEGMENTS, previous, startedAt: STARTED, speakers: SPEAKERS };

  it('live notes: block after the header, refs in <current_notes> (unknown ids dropped), prefixes in the lines', async () => {
    const { client, calls } = createFakeCreateClient([{ text: JSON.stringify(GOOD_SPEAKERS) }]);
    const notes = await new ClaudeLiveNotesUpdater({ client: client as unknown as LiveNotesClient }).update(liveReq);
    const body = calls[0]?.body as any;
    const content: string = body.messages[0].content;
    expect(content).toContain('Write the notes in: Turkish\n<speakers>\n0: Ayşe\n1: Speaker 2\n</speakers>\n<current_notes>');
    const current = JSON.parse(content.split('<current_notes>\n')[1]!.split('\n</current_notes>')[0]!);
    expect(current.keyPoints[0]).toEqual({ text: 'kp', src: [0], speakerRefs: [0, 1] });
    expect(current.decisions[0].speakerRefs).toEqual([]);
    expect(current.actionItems.map((x: any) => x.ownerRef)).toEqual([0, null, null]);
    expect(content).toContain('Speaker 2: Good morning');
    expect(body.system).toContain('Keep the ownerRef and speakerRefs');
    expect(body.output_config.format.schema).toEqual(JSON.parse(JSON.stringify(NOTES_JSON_SCHEMA_WITH_SPEAKERS)));
    expect(notes.actionItems[0]).toMatchObject({ ownerSpeakerId: 'spk-2' });
  });

  it('previousNotesForModel without attribution has no ref keys at all', () => {
    const prev = previousNotesForModel(previous, SEGMENTS) as any;
    expect(JSON.stringify(prev)).not.toMatch(/speakerRefs|ownerRef/u);
    const msg = buildLiveUserMessage(liveReq, selectLiveSegments(liveReq));
    expect(msg).not.toContain('<speakers>');
  });
});

describe('notes translation copies speaker fields in code', () => {
  const source: MeetingNotes = {
    sessionId: 's1',
    kind: 'final',
    language: 'tr',
    origin: 'generated',
    translatedFrom: null,
    title: 'Başlık',
    overview: 'Özet',
    keyPoints: [{ text: 'kp', sourceSegmentIds: ['seg-0'], speakerIds: ['spk-1', 'spk-2'] }],
    decisions: [{ text: 'karar', sourceSegmentIds: [] }],
    actionItems: [
      { owner: 'Ayşe', task: 'gönder', due: 'cuma', sourceSegmentIds: [], ownerSpeakerId: 'spk-1' },
      { owner: 'Hukuk', task: 'incele', due: null, sourceSegmentIds: [] },
    ],
    openQuestions: [{ text: 'soru', sourceSegmentIds: [], speakerIds: ['spk-2'] }],
    coveredSegmentCount: 3,
    generatedAt: STARTED,
    model: 'm',
  };

  it('flatten skips the owner of a speaker-attributed item, keeps others; ids are never flattened', () => {
    const items = flattenNotes(source);
    expect(items.map((i) => i.k)).toContain('ai.1.owner');
    expect(items.map((i) => i.k)).not.toContain('ai.0.owner');
    expect(JSON.stringify(items)).not.toMatch(/spk-/u);
  });

  it('rebuildNotes keeps speakerIds / ownerSpeakerId (and the untranslated owner)', () => {
    const r = rebuildNotes(source, [
      { k: 'kp.0', t: 'point' },
      { k: 'ai.0.task', t: 'send' },
      { k: 'ai.1.owner', t: 'Legal' },
      { k: 'oq.0', t: 'question' },
    ]).notes;
    expect(r.keyPoints[0]).toEqual({ text: 'point', sourceSegmentIds: ['seg-0'], speakerIds: ['spk-1', 'spk-2'] });
    expect(r.actionItems[0]).toMatchObject({ owner: 'Ayşe', task: 'send', ownerSpeakerId: 'spk-1' });
    expect(r.actionItems[1]).not.toHaveProperty('ownerSpeakerId');
    expect(r.openQuestions[0]?.speakerIds).toEqual(['spk-2']);
  });

  it('ClaudeNotesTranslator never sends ids to the model and copies them into the result', async () => {
    const { client, calls } = createFakeCreateClient([
      {
        text: JSON.stringify({
          items: [
            { k: 'title', t: 'Title' },
            { k: 'overview', t: 'Summary' },
            { k: 'kp.0', t: 'point' },
            { k: 'dec.0', t: 'decision' },
            { k: 'ai.0.task', t: 'send' },
            { k: 'ai.0.due', t: 'Friday' },
            { k: 'ai.1.task', t: 'review' },
            { k: 'ai.1.owner', t: 'Legal' },
            { k: 'oq.0', t: 'question' },
          ],
        }),
      },
    ]);
    const out = await new ClaudeNotesTranslator({ client: client as unknown as NotesTranslatorClient }).translateNotes({
      notes: source,
      targetLanguage: 'en',
    });
    expect(JSON.stringify(calls[0]?.body)).not.toMatch(/spk-|speakerIds|ownerSpeakerId/u);
    expect(out.keyPoints[0]?.speakerIds).toEqual(['spk-1', 'spk-2']);
    expect(out.actionItems[0]?.ownerSpeakerId).toBe('spk-1');
  });

  it('MockNotesTranslator copies them too', async () => {
    const out = await new MockNotesTranslator().translateNotes({ notes: source, targetLanguage: 'en' });
    expect(out.keyPoints[0]?.speakerIds).toEqual(['spk-1', 'spk-2']);
    expect(out.actionItems[0]).toMatchObject({ ownerSpeakerId: 'spk-1', owner: 'Ayşe' });
    expect(out.actionItems[1]).not.toHaveProperty('ownerSpeakerId');
    expect(out.openQuestions[0]?.speakerIds).toEqual(['spk-2']);
  });
});

describe('mock notes in attribution mode', () => {
  const finalReq: NotesRequest = { sessionId: 's1', language: 'en', config: CONFIG, segments: SEGMENTS, startedAt: STARTED, endedAt: STARTED, speakers: SPEAKERS };
  const last = [seg(0, 'one', 'spk-1'), seg(1, 'two', 'spk-2')];

  it('final: owner = last segment speaker, decisions[0].speakerIds = first segment speaker', async () => {
    const notes = await new MockNotesGenerator().generate({ ...finalReq, segments: last });
    expect(notes.actionItems[0]).toMatchObject({ owner: 'Speaker 2', ownerSpeakerId: 'spk-2' });
    expect(notes.decisions[0]?.speakerIds).toEqual(['spk-1']);
  });

  it('final: unchanged without speakers, with an empty list, or when no segment uses them', async () => {
    const plain = await new MockNotesGenerator().generate({ ...finalReq, speakers: undefined, segments: last });
    expect(plain.actionItems[0]?.owner).toBe('Mock owner');
    expect(JSON.stringify(plain)).not.toMatch(/speakerIds|ownerSpeakerId/u);
    expect(await new MockNotesGenerator().generate({ ...finalReq, speakers: [], segments: last })).toEqual(plain);
    const noUse = [seg(0, 'one'), seg(1, 'two')];
    expect(await new MockNotesGenerator().generate({ ...finalReq, segments: noUse })).toEqual(
      await new MockNotesGenerator().generate({ ...finalReq, speakers: undefined, segments: noUse }),
    );
  });

  it('final: a last segment without a speaker gets no ownerSpeakerId', async () => {
    const notes = await new MockNotesGenerator().generate({ ...finalReq, segments: [seg(0, 'one', 'spk-1'), seg(1, 'two')] });
    expect(notes.actionItems[0]).toEqual(expect.objectContaining({ owner: 'Mock owner' }));
    expect(notes.actionItems[0]).not.toHaveProperty('ownerSpeakerId');
    expect(notes.decisions[0]?.speakerIds).toEqual(['spk-1']);
  });

  it('live: one attributed decision and action item in attribution mode, none otherwise', async () => {
    const req: LiveNotesRequest = { sessionId: 's1', language: 'en', config: CONFIG, segments: last, previous: null, startedAt: STARTED, speakers: SPEAKERS };
    const on = await new MockLiveNotesUpdater().update(req);
    expect(on.actionItems).toHaveLength(1);
    expect(on.actionItems[0]).toMatchObject({ owner: 'Speaker 2', ownerSpeakerId: 'spk-2' });
    expect(on.decisions[0]?.speakerIds).toEqual(['spk-1']);
    const off = await new MockLiveNotesUpdater().update({ ...req, speakers: undefined });
    expect(off.actionItems).toEqual([]);
    expect(off.decisions).toEqual([]);
  });
});

describe('eval fixture (offline)', () => {
  const fx = makeSpeakerFixture();

  it('is a 10-minute, 3-speaker meeting where attribution mode is on', () => {
    expect(fx.segments).toHaveLength(100);
    expect(new Set(fx.segments.map((s) => s.speakerId)).size).toBe(3);
    expect(buildAttribution(fx.speakers, fx.segments)).not.toBeNull();
    for (const e of fx.expectations) expect(fx.segments.some((s) => e.task.test(s.text))).toBe(true);
  });

  it('prefixes add a modest number of characters (measured on the fixture)', () => {
    const a = buildAttribution(fx.speakers, fx.segments);
    const plain = buildCompactTranscript(fx.config, fx.startedAt, 'tr', fx.segments);
    const withSp = buildCompactTranscript(fx.config, fx.startedAt, 'tr', fx.segments, a);
    const delta = withSp.length - plain.length;
    expect(delta).toBeGreaterThan(0);
    expect(delta / plain.length).toBeLessThan(0.25);
  });

  it('scoring: ids and names, null expectation, missing item', () => {
    const items: ActionItem[] = [
      { owner: 'Ayşe', task: 'Prepare the pricing draft', due: null, sourceSegmentIds: [], ownerSpeakerId: 'spk-1' },
      { owner: 'Zeynep', task: 'Update the launch checklist', due: null, sourceSegmentIds: [], ownerSpeakerId: 'spk-3' },
      { owner: null, task: 'Book the venue', due: null, sourceSegmentIds: [] },
    ];
    const byId = scoreOwners(items, fx.expectations);
    expect(byId).toMatchObject({ expected: 5, found: 3, correct: 2 }); // pricing ok, venue ok; checklist wrong; others missing
    const byName = scoreOwnerNames(items, fx.expectations, fx.speakers);
    expect(byName).toMatchObject({ expected: 5, found: 3, correct: 2 });
    expect(byId.lines.some((l) => l.startsWith('FAIL'))).toBe(true);
  });
});
