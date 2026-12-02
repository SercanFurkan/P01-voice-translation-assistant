import type { AppHandle } from '@p01/backend';
import { LATEST_PROTOCOL_VERSION, type SpeakersChangedResponse, type SpeakersResponse } from '@p01/shared';
import { expect, it } from 'vitest';
import { boot, getDownload, MeetingClient, request, startMeeting } from './meeting-harness';

const SENTENCE_FRAMES = 30;
const ORIGIN = 'http://127.0.0.1:5173';
const ENV = { DIARIZATION: 'true', LIVE_NOTES: 'false' };
const V3 = { protocolVersion: LATEST_PROTOCOL_VERSION };

/** Mock STT: speaker A for sentences 0-1, B for 2-3 (ARCHITECTURE §17.4). Three sentences give two speakers. */
async function runMeeting(app: AppHandle, protocolVersion: number, sentences = 3) {
  const { client, started } = await startMeeting(app, undefined, { protocolVersion });
  client.sendAudio(SENTENCE_FRAMES * sentences);
  await client.waitFor('transcript.final', ({ segment }) => segment.index === sentences - 1, undefined, 8000);
  client.send({ type: 'session.end' });
  const ended = await client.waitFor('session.ended');
  const ready = await client.waitFor('notes.ready');
  return { client, started, ended, ready };
}

function api(app: AppHandle, path: string, method: string, body: unknown) {
  return fetch(`${app.url}${path}`, {
    method,
    headers: { 'content-type': 'application/json', origin: ORIGIN },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(3000),
  });
}

const lastUpdate = (client: MeetingClient) => client.ofType('speakers.update').at(-1)!.speakers;

it('rename and merge push speakers.update to the v3 socket and change the exports', async () => {
  const { app } = await boot({ env: ENV });
  const { client, started, ended } = await runMeeting(app, LATEST_PROTOCOL_VERSION);
  const sid = started.sessionId;
  expect(started.config.diarization).toBe(true);

  const before = await getDownload(app, ended.downloads.markdown, 'text/markdown');
  expect(before.body).toContain('Speaker 1');
  expect(before.body).toContain('Speaker 2');
  const speakers = (await (await request(app, `/api/sessions/${sid}/speakers`)).json() as SpeakersResponse).speakers;
  expect(speakers.map(({ id }) => id)).toEqual(['spk-1', 'spk-2']);

  // Notes are ready now: a rename makes them stale.
  const updatesBefore = client.ofType('speakers.update').length;
  const renamed = await api(app, `/api/sessions/${sid}/speakers/spk-1`, 'PATCH', { displayName: 'Ayşe' });
  expect(renamed.status).toBe(200);
  const renamedBody = await renamed.json() as SpeakersChangedResponse;
  expect(renamedBody.notesStale).toBe(true);
  expect(renamedBody.speakers.find(({ id }) => id === 'spk-1')).toMatchObject({ displayName: 'Ayşe', origin: 'manual' });
  await client.waitFor('speakers.update', ({ speakers: list }) => list.some(({ displayName }) => displayName === 'Ayşe'));
  expect(client.ofType('speakers.update').length).toBe(updatesBefore + 1);

  const afterRename = await getDownload(app, ended.downloads.markdown, 'text/markdown');
  expect(afterRename.body).toContain('Ayşe');
  expect(afterRename.body).not.toContain('Speaker 1');
  expect((await getDownload(app, ended.downloads.notes, 'text/markdown')).body).toContain('Ayşe');
  expect((await getDownload(app, ended.downloads.text, 'text/plain')).body).toContain('Ayşe');

  // Merge speaker 2 into speaker 1.
  const merged = await api(app, `/api/sessions/${sid}/speakers/merge`, 'POST', { from: ['spk-2'], into: 'spk-1' });
  expect(merged.status).toBe(200);
  expect((await merged.json() as SpeakersChangedResponse).notesStale).toBe(true);
  await client.waitFor('speakers.update', ({ speakers: list }) => list.some(({ mergedInto }) => mergedInto === 'spk-1'));
  expect(lastUpdate(client).find(({ id }) => id === 'spk-2')).toMatchObject({ mergedInto: 'spk-1' });

  const afterMerge = (await getDownload(app, ended.downloads.markdown, 'text/markdown')).body;
  expect(afterMerge).not.toContain('Speaker 2');
  expect(afterMerge).toMatch(/- Speakers: Ayşe\r?\n/);
  expect((afterMerge.match(/\*\*\[[\d:]+\] Ayşe/g) ?? []).length).toBe(3);
  expect((await getDownload(app, ended.downloads.notes, 'text/markdown')).body).not.toContain('Speaker 2');

  // Reset the name: the label comes back.
  const reset = await api(app, `/api/sessions/${sid}/speakers/spk-1`, 'PATCH', { displayName: null });
  expect(reset.status).toBe(200);
  expect((await getDownload(app, ended.downloads.markdown, 'text/markdown')).body).toContain('Speaker 1');
});

it('notesStale is false while no final notes exist, and speakers REST rejects bad input', async () => {
  const { app } = await boot({ env: ENV });
  const { client, started } = await startMeeting(app, undefined, V3);
  client.sendAudio(SENTENCE_FRAMES);
  await client.waitFor('speakers.update');
  const sid = started.sessionId;
  const response = await api(app, `/api/sessions/${sid}/speakers/spk-1`, 'PATCH', { displayName: 'Ali' });
  expect(response.status).toBe(200);
  expect((await response.json() as SpeakersChangedResponse).notesStale).toBe(false);
  expect((await api(app, `/api/sessions/${sid}/speakers/spk-1`, 'PATCH', { displayName: 'a\u0000b' })).status).toBe(400);
  expect((await api(app, `/api/sessions/${sid}/speakers/spk-9`, 'PATCH', { displayName: 'x' })).status).toBe(404);
  expect((await api(app, `/api/sessions/${sid}/speakers/merge`, 'POST', { from: ['spk-1'], into: 'spk-1' })).status).toBe(400);
});

it('gives new SpeakerIds to the same voices after a stream drop', async () => {
  const { app } = await boot({ env: ENV, faults: { sttDropAfterMs: 5000 } });
  const { client } = await startMeeting(app, undefined, V3);
  await client.waitFor('status', (message) => message.stt === 'connected');
  client.sendAudio(50);
  await client.waitFor('status', (message) => message.stt === 'reconnecting');
  client.sendAudio(40);
  await client.waitFor('status', (message) => message.stt === 'connected', undefined, 8000);
  await client.streamAudio(60);
  await client.waitFor('transcript.final', ({ segment }) => segment.index >= 3, undefined, 8000);

  const finals = client.ofType('transcript.final').map(({ segment }) => segment);
  const ids = finals.map(({ speakerId }) => speakerId);
  expect(ids.every(Boolean)).toBe(true);
  // Soniox numbering restarts on a new stream: labels "1"/"2" after the drop must not reuse pre-drop ids.
  expect(new Set(ids).size).toBeGreaterThanOrEqual(3);
  const list = lastUpdate(client);
  expect(list.map(({ ordinal }) => ordinal)).toEqual(list.map((_, index) => index + 1));
  expect(new Set(list.map(({ id }) => id))).toEqual(new Set(ids));
}, 25_000);

it('flipping partial labels never create phantom speakers', async () => {
  const { app } = await boot({ env: ENV, faults: { sttSpeakerFlipEvery: 1 } });
  const { client } = await startMeeting(app, undefined, V3);
  client.sendAudio(SENTENCE_FRAMES * 3);
  await client.waitFor('transcript.final', ({ segment }) => segment.index === 2, undefined, 8000);
  client.send({ type: 'session.end' });
  await client.waitFor('session.ended');

  const finalIds = new Set(client.ofType('transcript.final').map(({ segment }) => segment.speakerId));
  expect(finalIds.size).toBe(2);
  expect(finalIds.has(undefined)).toBe(false);
  expect(lastUpdate(client)).toHaveLength(2);
  const announced = new Set<string>();
  for (const message of client.messages) {
    if (message.type === 'speakers.update') message.speakers.forEach(({ id }) => announced.add(id));
    // A partial only references speakers that are already announced.
    if (message.type === 'transcript.partial' && message.speakerId) expect(announced.has(message.speakerId)).toBe(true);
  }
  for (const id of announced) expect(finalIds.has(id), `phantom speaker ${id}`).toBe(true);
});

it('DIARIZATION=false and no override: no speakers anywhere', async () => {
  const { app } = await boot({ env: { LIVE_NOTES: 'false' } });
  const { client, started, ended } = await runMeeting(app, LATEST_PROTOCOL_VERSION);
  expect(started.config.diarization).toBe(false);
  expect(client.ofType('speakers.update')).toEqual([]);
  for (const frame of client.rawFrames) expect(frame).not.toMatch(/speakerId|speakerIds|ownerSpeakerId|speakers\.update/);
  const markdown = (await getDownload(app, ended.downloads.markdown, 'text/markdown')).body;
  const text = (await getDownload(app, ended.downloads.text, 'text/plain')).body;
  const notes = (await getDownload(app, ended.downloads.notes, 'text/markdown')).body;
  for (const body of [markdown, text, notes]) expect(body).not.toMatch(/Speaker \d|Speakers:/);
  const list = await (await request(app, `/api/sessions/${started.sessionId}/speakers`)).json() as SpeakersResponse;
  expect(list.speakers).toEqual([]);
});

it('a v3 per-session override turns diarization on although the server default is off', async () => {
  const { app } = await boot({ env: { LIVE_NOTES: 'false' } });
  const { client, started } = await startMeeting(app, undefined, { ...V3, diarization: true });
  expect(started.config.diarization).toBe(true);
  client.sendAudio(SENTENCE_FRAMES);
  expect((await client.waitFor('speakers.update')).speakers).toHaveLength(1);
});

it('a v3 client resumes with the full speaker list in the snapshot', async () => {
  const { app } = await boot({ env: ENV, graceMs: 10_000 });
  const { client, started } = await startMeeting(app, undefined, V3);
  client.sendAudio(SENTENCE_FRAMES * 3);
  await client.waitFor('transcript.final', ({ segment }) => segment.index === 2, undefined, 8000);
  const known = lastUpdate(client);
  await client.disconnect();

  const resumed = await MeetingClient.connect(app);
  resumed.resume(started, LATEST_PROTOCOL_VERSION);
  const snapshot = await resumed.waitFor('session.snapshot');
  expect(snapshot.speakers).toEqual(known);
  expect(snapshot.config.diarization).toBe(true);
  for (const segment of snapshot.segments) expect(snapshot.speakers!.map(({ id }) => id)).toContain(segment.speakerId);

  // A client drop opens a new STT stream: new labels, so new ids, announced before their final.
  await resumed.waitFor('status', (message) => message.state === 'active' && message.stt === 'connected');
  resumed.sendAudio(SENTENCE_FRAMES);
  const next = await resumed.waitFor('transcript.final', ({ segment }) => segment.index === 3, undefined, 8000);
  expect(known.map(({ id }) => id)).not.toContain(next.segment.speakerId);
  const update = await resumed.waitFor('speakers.update');
  expect(resumed.messages.indexOf(update)).toBeLessThan(resumed.messages.indexOf(next));
  expect(update.speakers.map(({ id }) => id)).toContain(next.segment.speakerId);
});

it('every speakers.update introduces a speaker and precedes the first final that references it', async () => {
  const { app } = await boot({ env: ENV });
  const { client } = await runMeeting(app, LATEST_PROTOCOL_VERSION, 4);
  const announced = new Set<string>();
  for (const message of client.messages) {
    if (message.type === 'speakers.update') {
      const before = announced.size;
      message.speakers.forEach(({ id }) => announced.add(id));
      expect(announced.size, 'update without a new speaker').toBeGreaterThan(before);
    }
    if (message.type === 'transcript.final' && message.segment.speakerId) {
      expect(announced.has(message.segment.speakerId), `final ${message.segment.id} before its speakers.update`).toBe(true);
    }
  }
  expect(announced.size).toBe(2);
});

it('a v2 socket gets no push when a speaker is renamed over REST during the meeting', async () => {
  const { app } = await boot({ env: ENV });
  const { client, started } = await startMeeting(app, undefined, { protocolVersion: 2 });
  client.sendAudio(SENTENCE_FRAMES * 3);
  await client.waitFor('transcript.final', ({ segment }) => segment.index === 2, undefined, 8000);
  const frames = client.rawFrames.length;
  expect((await api(app, `/api/sessions/${started.sessionId}/speakers/spk-1`, 'PATCH', { displayName: 'Mehmet' })).status).toBe(200);
  client.send({ type: 'ping' } as never);
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(client.rawFrames.slice(frames).filter((raw) => raw.includes('speakers'))).toEqual([]);
  client.send({ type: 'session.end' });
  const ended = await client.waitFor('session.ended');
  expect((await getDownload(app, ended.downloads.markdown, 'text/markdown')).body).toContain('Mehmet');
});

it('speakers and renamed exports survive a server restart', async () => {
  const first = await boot({ env: ENV });
  const { client, started, ended } = await runMeeting(first.app, LATEST_PROTOCOL_VERSION);
  expect((await api(first.app, `/api/sessions/${started.sessionId}/speakers/spk-2`, 'PATCH', { displayName: 'Zeynep' })).status).toBe(200);
  await client.disconnect();
  await first.app.close();

  const second = await boot({ env: ENV, dataDir: first.dataDir });
  const list = await (await request(second.app, `/api/sessions/${started.sessionId}/speakers`)).json() as SpeakersResponse;
  expect(list.speakers.map(({ id, displayName }) => [id, displayName])).toEqual([['spk-1', null], ['spk-2', 'Zeynep']]);
  const markdown = (await getDownload(second.app, ended.downloads.markdown, 'text/markdown')).body;
  expect(markdown).toContain('Zeynep');
  expect(markdown).toContain('Speaker 1');
});
