import { AUDIO_FORMAT, LATEST_PROTOCOL_VERSION, type ClientMessage } from '@p01/shared';
import { expect, it } from 'vitest';
import { boot, getJson, MeetingClient } from './meeting-harness';

const SENTENCE_FRAMES = 30; // the mock STT closes a sentence per 3 s of audio

async function start(app: Parameters<typeof MeetingClient.connect>[0], protocolVersion: number) {
  const client = await MeetingClient.connect(app);
  client.send({
    type: 'session.start',
    protocolVersion,
    config: { sourceLanguage: 'tr', targetLanguage: 'en', bidirectional: true, audioSources: ['tab'], diarization: true },
    audio: AUDIO_FORMAT,
  } as ClientMessage);
  await client.waitFor('session.started');
  return client;
}

const roster = { type: 'meeting.participants', platform: 'meet', at: 0, participants: [{ pid: 'p1', name: 'Ayşe', isSelf: false }] } as unknown as ClientMessage;
const talk = { type: 'meeting.speaking', platform: 'meet', events: [{ pid: 'p1', speaking: true, at: 500 }, { pid: 'p1', speaking: false, at: 3500 }] } as unknown as ClientMessage;

it('meeting.participants + meeting.speaking name the speaker of a segment end to end (v3)', async () => {
  const { app } = await boot({ env: { LIVE_NOTES: 'false', DIARIZATION: 'true' } });
  const client = await start(app, LATEST_PROTOCOL_VERSION);
  client.send(roster);
  client.send(talk);
  client.sendAudio(SENTENCE_FRAMES);
  const final = await client.waitFor('transcript.final', undefined, undefined, 8000);
  const speakers = client.ofType('speakers.update').at(-1)!.speakers;
  const named = speakers.find((s) => s.id === final.segment.speakerId);
  expect(named).toMatchObject({ displayName: 'Ayşe', origin: 'platform' });
  expect(client.ofType('error')).toHaveLength(0);
  client.send({ type: 'session.end' });
  await client.waitFor('session.ended');
});

it('a v2 socket rejects meeting messages non-fatally and keeps working', async () => {
  const { app } = await boot({ env: { LIVE_NOTES: 'false' } });
  const client = await start(app, 2);
  client.send(roster);
  const rejected = await client.waitFor('error');
  expect(rejected).toMatchObject({ fatal: false, error: { code: 'INVALID_MESSAGE' } });
  client.sendAudio(SENTENCE_FRAMES);
  const final = await client.waitFor('transcript.final', undefined, undefined, 8000);
  expect(final.segment).not.toHaveProperty('speakerId');
  client.send({ type: 'session.end' });
  await client.waitFor('session.ended');
});

it('/api/config advertises features.platformSpeakers', async () => {
  const { app } = await boot();
  expect(await getJson(app, '/api/config')).toMatchObject({ features: { platformSpeakers: true } });
});
