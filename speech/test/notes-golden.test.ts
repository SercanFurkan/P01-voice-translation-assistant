import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { LiveNotesRequest, MeetingNotes, NotesRequest, Speaker, TranscriptSegment } from '@p01/shared';
import { ClaudeLiveNotesUpdater } from '../src/notes/claude-live-notes';
import type { LiveNotesClient } from '../src/notes/claude-live-notes';
import { ClaudeNotesGenerator } from '../src/notes/claude-notes-generator';
import type { NotesGeneratorClient } from '../src/notes/claude-notes-generator';
import { createFakeCreateClient, createFakeStreamClient } from './helpers/fake-notes-client';

/**
 * Golden request bodies recorded BEFORE the speaker work (issue #4, KS3). Without speakers the request sent to
 * the model (system prompt, JSON schema, user message, every other field) must stay byte-identical.
 * Regenerate deliberately with UPDATE_GOLDEN=1 (never needed for the no-speaker cases).
 * Re-recorded once for issue #10 (key moments): the notes schema gained `moments` and the prompts one rule; nothing else changed.
 */
const GOLDEN_DIR = join(fileURLToPath(new URL('.', import.meta.url)), 'golden');

function expectGolden(name: string, value: unknown): void {
  const path = join(GOLDEN_DIR, `${name}.json`);
  const text = JSON.stringify(value, null, 2) + '\n';
  if (process.env.UPDATE_GOLDEN === '1') {
    mkdirSync(GOLDEN_DIR, { recursive: true });
    writeFileSync(path, text);
  }
  expect(existsSync(path), `missing golden file ${name}.json`).toBe(true);
  expect(text).toBe(readFileSync(path, 'utf8').replace(/\r\n/gu, '\n'));
}

const CONFIG: NotesRequest['config'] = {
  sourceLanguage: 'tr',
  targetLanguage: 'en',
  bidirectional: true,
  notesLanguages: ['tr'],
  audioSources: ['mic'],
  translatePartials: false,
  liveNotes: true,
};

const LINES: ReadonlyArray<readonly ['tr' | 'en', string]> = [
  ['tr', 'Günaydın, bugün lansman tarihini konuşacağız.'],
  ['en', "Thanks. Let's start with the launch date <draft> & budget."],
  ['tr', 'Lansmanı 15 Aralık olarak sabitliyoruz.'],
  ['en', 'I will prepare the pricing draft by Friday.'],
  ['tr', 'Hukuk ekibine sözleşmeyi sormamız gerekiyor.'],
];

function segments(withSpeaker: boolean): TranscriptSegment[] {
  return LINES.map(([language, text], i) => ({
    id: `seg-${i}`,
    index: i,
    text,
    language,
    startMs: i * 5000,
    endMs: i * 5000 + 4000,
    source: 'mixed',
    translation: { language: 'en', text: 'SECRET-TRANSLATION', status: 'done' } as TranscriptSegment['translation'],
    finalizedAt: '2026-11-20T14:03:00.000Z',
    ...(withSpeaker ? { speakerId: i % 2 === 0 ? 'spk-1' : 'spk-2' } : {}),
  })) as TranscriptSegment[];
}

const SPEAKERS: Speaker[] = [
  { id: 'spk-1', ordinal: 1, label: 'Speaker 1', displayName: 'Ayşe', origin: 'diarization', mergedInto: null },
  { id: 'spk-2', ordinal: 2, label: 'Speaker 2', displayName: null, origin: 'diarization', mergedInto: null },
];

const STARTED = '2026-11-20T14:03:00.000Z';
const FINAL_REQ: NotesRequest = {
  sessionId: 's1', language: 'tr', config: CONFIG, segments: segments(false), startedAt: STARTED, endedAt: '2026-11-20T14:45:00.000Z',
};
const GOOD = JSON.stringify({ title: 'T', overview: 'O', keywords: [], keyPoints: [], decisions: [], actionItems: [], openQuestions: [] });

async function finalBody(request: NotesRequest): Promise<unknown> {
  const { client, calls } = createFakeStreamClient([{ text: GOOD }]);
  await new ClaudeNotesGenerator({ client: client as unknown as NotesGeneratorClient, model: 'opus-x', effort: 'medium' }).generate(request);
  return calls[0]?.body;
}

const PREVIOUS: MeetingNotes = {
  sessionId: 's1',
  kind: 'live',
  language: 'tr',
  origin: 'generated',
  translatedFrom: null,
  title: 'Eski',
  overview: 'Eski özet',
  keywords: ['lansman'],
  keyPoints: [{ text: 'kp', sourceSegmentIds: ['seg-1', 'seg-0'] }],
  decisions: [{ text: 'dec', sourceSegmentIds: ['seg-2'] }],
  actionItems: [{ owner: 'Ayşe', task: 'iş', due: null, sourceSegmentIds: ['seg-3'] }],
  openQuestions: [{ text: 'soru', sourceSegmentIds: [] }],
  coveredSegmentCount: 2,
  generatedAt: '2026-11-20T14:10:00.000Z',
  model: 'm',
};

async function liveBody(request: LiveNotesRequest): Promise<unknown> {
  const { client, calls } = createFakeCreateClient([{ text: GOOD }]);
  await new ClaudeLiveNotesUpdater({ client: client as unknown as LiveNotesClient, model: 'haiku-x' }).update(request);
  return calls[0]?.body;
}

const liveReq = (previous: MeetingNotes | null, segs = segments(false)): LiveNotesRequest => ({
  sessionId: 's1', language: 'tr', config: CONFIG, segments: segs, previous, startedAt: STARTED,
});

describe('no speakers: requests are byte-identical to the pre-v3 ones (golden)', () => {
  it('final notes request', async () => {
    expectGolden('notes-final-request', await finalBody(FINAL_REQ));
  });

  it('final notes request: speakers [] or unused speakers or segments with ids but no list are the same request', async () => {
    const golden = await finalBody(FINAL_REQ);
    expect(await finalBody({ ...FINAL_REQ, speakers: [] })).toEqual(golden);
    expect(await finalBody({ ...FINAL_REQ, speakers: SPEAKERS })).toEqual(golden); // no segment has a speakerId
    expect(await finalBody({ ...FINAL_REQ, segments: segments(true) })).toEqual(golden); // ids but no list
    expect(await finalBody({ ...FINAL_REQ, segments: segments(true), speakers: [] })).toEqual(golden);
    const unknown = segments(true).map((s) => ({ ...s, speakerId: 'spk-9' }));
    expect(await finalBody({ ...FINAL_REQ, segments: unknown, speakers: SPEAKERS })).toEqual(golden); // ids not in the list
    expect(JSON.stringify(await finalBody({ ...FINAL_REQ, speakers: SPEAKERS }))).toBe(JSON.stringify(golden));
  });

  it('live notes request, first update', async () => {
    expectGolden('notes-live-request-first', await liveBody(liveReq(null)));
  });

  it('live notes request with a previous draft', async () => {
    expectGolden('notes-live-request-previous', await liveBody(liveReq(PREVIOUS)));
  });

  it('live notes request: unused speakers change nothing', async () => {
    const plain = await liveBody(liveReq(PREVIOUS));
    const withList = { ...liveReq(PREVIOUS), speakers: SPEAKERS };
    expect(JSON.stringify(await liveBody(withList))).toBe(JSON.stringify(plain));
    expect(JSON.stringify(await liveBody({ ...liveReq(PREVIOUS, segments(true)), speakers: [] }))).toBe(JSON.stringify(plain));
  });
});
