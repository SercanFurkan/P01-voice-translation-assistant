import { AUDIO_FORMAT, LATEST_PROTOCOL_VERSION, type ClientMessage } from '@p01/shared';
import { expect, it } from 'vitest';
import { boot, MeetingClient } from './meeting-harness';

const SENTENCE_FRAMES = 30; // the mock STT closes a sentence per 3 s of audio

async function start(app: Parameters<typeof MeetingClient.connect>[0], protocolVersion: number) {
  const client = await MeetingClient.connect(app);
  client.send({
    type: 'session.start',
    protocolVersion,
    config: { sourceLanguage: 'tr', targetLanguage: 'en', bidirectional: true, audioSources: ['mic', 'tab'] },
    audio: AUDIO_FORMAT,
  } as ClientMessage);
  const started = await client.waitFor('session.started');
  return { client, started };
}

const levels = (fromMs: number, mic: number, tab: number, n = SENTENCE_FRAMES) =>
  ({ type: 'audio.levels', fromMs, frameMs: 100, mic: Array(n).fill(mic), tab: Array(n).fill(tab) }) as unknown as ClientMessage;

it('synthetic levels set segment.source and the Me/Others channel speakers end to end', async () => {
  const { app } = await boot({ env: { LIVE_NOTES: 'false' } });
  const { client } = await start(app, LATEST_PROTOCOL_VERSION);

  // Levels first (same socket, so they are processed before the audio): local, remote, overlap.
  client.send(levels(0, -25, -80));
  client.send(levels(3000, -80, -25));
  client.send(levels(6000, -25, -27));
  client.sendAudio(SENTENCE_FRAMES * 3);
  await client.waitFor('transcript.final', ({ segment }) => segment.index === 2, undefined, 8000);

  const segments = client.ofType('transcript.final').map(({ segment }) => segment);
  expect(segments.map((s) => s.source)).toEqual(['mic', 'tab', 'mixed']);
  expect(client.ofType('error')).toHaveLength(0);

  const speakers = client.ofType('speakers.update').at(-1)!.speakers;
  expect(speakers.map((s) => [s.label, s.origin, s.isLocalUser ?? false])).toEqual([
    ['Me', 'channel', true],
    ['Others', 'channel', false],
  ]);
  expect(segments[0]!.speakerId).toBe(speakers[0]!.id);
  expect(segments[1]!.speakerId).toBe(speakers[1]!.id);
  expect(segments[2]).not.toHaveProperty('speakerId');

  // Bad hints are dropped non-fatally; the session keeps running.
  client.send({ ...levels(9000, -25, -80), frameMs: 50 } as unknown as ClientMessage);
  const rejected = await client.waitFor('error');
  expect(rejected.fatal).toBe(false);
  expect(rejected.error.code).toBe('INVALID_MESSAGE');
  client.send({ type: 'session.end' });
  await client.waitFor('session.ended');
});

it('a v2 socket rejects audio.levels non-fatally and keeps working; no v3 key leaks', async () => {
  const { app } = await boot({ env: { LIVE_NOTES: 'false' } });
  const { client } = await start(app, 2);
  client.send(levels(0, -25, -80));
  const rejected = await client.waitFor('error');
  expect(rejected.fatal).toBe(false);
  expect(rejected.error.code).toBe('INVALID_MESSAGE');

  client.sendAudio(SENTENCE_FRAMES);
  const final = await client.waitFor('transcript.final', undefined, undefined, 8000);
  expect(final.segment.source).toBe('mixed');
  expect(final.segment).not.toHaveProperty('speakerId');
  expect(client.ofType('speakers.update')).toHaveLength(0);
  client.send({ type: 'session.end' });
  await client.waitFor('session.ended');
});
