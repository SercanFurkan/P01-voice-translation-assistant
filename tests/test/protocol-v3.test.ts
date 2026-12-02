import { once } from 'node:events';
import {
  AUDIO_FORMAT,
  LATEST_PROTOCOL_VERSION,
  PROTOCOL_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS,
  type ClientMessage,
} from '@p01/shared';
import { expect, it } from 'vitest';
import { boot, FAST_LIVE_NOTES, getDownload, getJson, MeetingClient, startMeeting } from './meeting-harness';

const SENTENCE_FRAMES = 30;
const DIARIZE = { DIARIZATION: 'true' };
/** Keys that exist only in protocol v3 (shared/src/protocol.ts). */
const V3_KEYS = new Set(['speakerId', 'speakerIds', 'ownerSpeakerId', 'speakers', 'diarization', 'isLocalUser', 'mergedInto']);

function v3KeyPaths(value: unknown, path = '$'): string[] {
  if (Array.isArray(value)) return value.flatMap((item, index) => v3KeyPaths(item, `${path}[${index}]`));
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, child]) =>
    [...(V3_KEYS.has(key) ? [`${path}.${key}`] : []), ...v3KeyPaths(child, `${path}.${key}`)]);
}

/** Every frame the client received must be v2-clean: no speakers.update, no v3-only key anywhere. */
function expectV2Clean(client: MeetingClient) {
  expect(client.rawFrames.length).toBeGreaterThan(0);
  for (const raw of client.rawFrames) {
    const frame = JSON.parse(raw) as { type: string };
    expect(frame.type, raw).not.toBe('speakers.update');
    expect(v3KeyPaths(frame), `${frame.type}: ${raw.slice(0, 300)}`).toEqual([]);
  }
}

async function finishMeeting(client: MeetingClient, sentences = 3, sendAudio = true) {
  if (sendAudio) client.sendAudio(SENTENCE_FRAMES * sentences);
  await client.waitFor('transcript.final', ({ segment }) => segment.index === sentences - 1, undefined, 8000);
  client.send({ type: 'session.end' });
  const ended = await client.waitFor('session.ended');
  await client.waitFor('notes.ready');
  return ended;
}

it('constants: PROTOCOL_VERSION stays 2, latest is 3, supported is [2, 3]', () => {
  expect(PROTOCOL_VERSION).toBe(2);
  expect(LATEST_PROTOCOL_VERSION).toBe(3);
  expect([...SUPPORTED_PROTOCOL_VERSIONS]).toEqual([2, 3]);
});

it('a v2 client sees no v3 key in any frame while its exports carry speaker labels', async () => {
  const { app } = await boot({ env: { ...DIARIZE, ...FAST_LIVE_NOTES } });
  const { client, started } = await startMeeting(app, ['tr', 'en'], { protocolVersion: 2 });
  // v2 cannot send config.diarization, so the effective value is hidden but the server default applies.
  expect(started.config).not.toHaveProperty('diarization');
  client.sendAudio(SENTENCE_FRAMES * 3);
  await client.waitFor('notes.live', () => true, undefined, 6000);
  const ended = await finishMeeting(client, 3, false);
  await client.waitFor('notes.ready', ({ notes }) => notes.language === 'en');
  expectV2Clean(client);
  expect(client.ofType('transcript.final').every(({ segment }) => segment.speakerId === undefined)).toBe(true);

  const markdown = (await getDownload(app, ended.downloads.markdown, 'text/markdown')).body;
  expect(markdown).toMatch(/- Speakers: Speaker 1, Speaker 2/);
  expect(markdown).toMatch(/\*\*\[[\d:]+\] Speaker 1 \(tr\)\*\*/);
  expect(markdown).toMatch(/\*\*\[[\d:]+\] Speaker 2 \(tr\)\*\*/);
  const text = (await getDownload(app, ended.downloads.text, 'text/plain')).body;
  expect(text).toMatch(/Speakers: Speaker 1, Speaker 2/);
  expect(text).toMatch(/\[[\d:]+\] Speaker 1 \(tr\)/);
  const notes = (await getDownload(app, ended.downloads.notes, 'text/markdown')).body;
  expect(notes).toMatch(/Speaker \d/);
});

it('a v2 client resumes without speakers in the snapshot, even for a session started over v3', async () => {
  const { app } = await boot({ env: DIARIZE, graceMs: 10_000 });
  const { client, started } = await startMeeting(app, undefined, { protocolVersion: 3 });
  client.sendAudio(SENTENCE_FRAMES * 3);
  await client.waitFor('transcript.final', ({ segment }) => segment.index === 2, undefined, 8000);
  expect(client.ofType('speakers.update').length).toBeGreaterThan(0);
  await client.disconnect();

  const resumed = await MeetingClient.connect(app);
  resumed.resume(started, 2);
  const snapshot = await resumed.waitFor('session.snapshot');
  expect(snapshot.segments).toHaveLength(3);
  resumed.sendAudio(SENTENCE_FRAMES);
  await resumed.waitFor('transcript.final', ({ segment }) => segment.index === 3, undefined, 8000);
  resumed.send({ type: 'session.end' });
  await resumed.waitFor('session.ended');
  await resumed.waitFor('notes.ready');
  expectV2Clean(resumed);
});

it('a v2 and a v3 client on the same server at the same time each get their own shape', async () => {
  const { app } = await boot({ env: { ...DIARIZE, ...FAST_LIVE_NOTES } });
  const [v2, v3] = await Promise.all([
    startMeeting(app, undefined, { protocolVersion: 2 }),
    startMeeting(app, undefined, { protocolVersion: 3 }),
  ]);
  expect(v2.started.sessionId).not.toBe(v3.started.sessionId);
  expect(v3.started.config.diarization).toBe(true);
  await Promise.all([finishMeeting(v2.client), finishMeeting(v3.client)]);

  expectV2Clean(v2.client);
  const finals = v3.client.ofType('transcript.final').map(({ segment }) => segment);
  expect(finals.every(({ speakerId }) => typeof speakerId === 'string')).toBe(true);
  expect(v3.client.ofType('speakers.update').length).toBeGreaterThan(0);
  // The v3 stream is the v2 stream plus the v3 keys.
  expect(finals.map(({ text }) => text)).toEqual(v2.client.ofType('transcript.final').map(({ segment }) => segment.text));
  expect(v3.client.ofType('notes.ready')[0]!.notes.actionItems.some((item) => item.ownerSpeakerId)).toBe(true);
});

it('a v3 client gets speakers.update before each final that references a new speaker', async () => {
  const { app } = await boot({ env: DIARIZE });
  const { client, started } = await startMeeting(app, undefined, { protocolVersion: 3 });
  expect(started.config.diarization).toBe(true);
  await finishMeeting(client, 4);
  const announced = new Set<string>();
  const seen = new Set<string>();
  for (const message of client.messages) {
    if (message.type === 'speakers.update') message.speakers.forEach(({ id }) => announced.add(id));
    if (message.type === 'transcript.final') {
      const id = message.segment.speakerId!;
      expect(announced.has(id), `${id} used before announced`).toBe(true);
      seen.add(id);
    }
  }
  expect(seen).toEqual(new Set(['spk-1', 'spk-2']));
  expect(client.ofType('error')).toEqual([]);
});

it.each([1, 4, 0, 99])('protocol version %i is rejected with UNSUPPORTED_PROTOCOL_VERSION on start', async (version) => {
  const { app } = await boot();
  const client = await MeetingClient.connect(app);
  const closed = once(client.socket, 'close');
  client.send({
    type: 'session.start',
    protocolVersion: version,
    config: { sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['mic'] },
    audio: AUDIO_FORMAT,
  } as unknown as ClientMessage);
  const error = await client.waitFor('error');
  expect(error).toMatchObject({ error: { code: 'UNSUPPORTED_PROTOCOL_VERSION' }, fatal: true });
  expect(error.error.message).toContain('2');
  expect(error.error.message).toContain('3');
  await closed;
  expect(client.ofType('session.started')).toEqual([]);
});

it.each([1, 4])('protocol version %i is rejected with UNSUPPORTED_PROTOCOL_VERSION on resume', async (version) => {
  const { app } = await boot({ graceMs: 10_000 });
  const { client, started } = await startMeeting(app);
  await client.disconnect();
  const resumed = await MeetingClient.connect(app);
  resumed.resume(started, version);
  expect(await resumed.waitFor('error')).toMatchObject({ error: { code: 'UNSUPPORTED_PROTOCOL_VERSION' }, fatal: true });
});

it('GET /api/config advertises v3 and the diarization default', async () => {
  const off = await boot();
  expect(await getJson(off.app, '/api/config')).toMatchObject({
    protocolVersion: 3, supportedProtocolVersions: [2, 3], features: { diarization: false },
  });
  const on = await boot({ env: DIARIZE });
  expect(await getJson(on.app, '/api/config')).toMatchObject({ features: { diarization: true } });
});

it('with DIARIZATION=false a v2 and a v3 client behave identically: no speakers anywhere', async () => {
  const { app } = await boot({ env: { ...FAST_LIVE_NOTES } });
  const runs = [];
  for (const protocolVersion of [2, 3]) {
    const { client, started } = await startMeeting(app, undefined, { protocolVersion });
    const ended = await finishMeeting(client);
    expect(client.ofType('speakers.update')).toEqual([]);
    for (const raw of client.rawFrames) {
      expect(raw).not.toMatch(/speakerId|speakerIds|ownerSpeakerId|"speakers"/);
    }
    // v3 may report diarization:false in config; v2 never has the key.
    if (protocolVersion === 2) expectV2Clean(client);
    else expect(started.config.diarization).toBe(false);
    const markdown = (await getDownload(app, ended.downloads.markdown, 'text/markdown')).body;
    expect(markdown).not.toMatch(/Speaker|Speakers:/);
    expect(markdown).toMatch(/\*\*\[[\d:]+\] \(tr\)\*\*/);
    runs.push(client.ofType('transcript.final').map(({ segment }) => segment.text));
  }
  expect(runs[1]).toEqual(runs[0]);
});
