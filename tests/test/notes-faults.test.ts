import { PROTOCOL_VERSION, AUDIO_FORMAT, type ApiErrorResponse, type NotesResponse } from '@p01/shared';
import { expect, it } from 'vitest';
import { boot, FAST_LIVE_NOTES, getDownload, getJson, MeetingClient, request, startMeeting } from './meeting-harness';

const SENTENCE_FRAMES = 30;
const LIVE_WAIT_MS = 15_000;
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

async function expectApiError(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  const body = await response.json() as ApiErrorResponse;
  expect(body.error.code).toBe(code);
}

it('keeps the live draft when final notes fail, falls back to it in markdown, and retries over REST', async () => {
  const { app, dataDir } = await boot({
    faults: { notesError: 'NOTES_FAILED', notesDelayMs: 1500 },
    env: FAST_LIVE_NOTES,
  });
  const { client, started } = await startMeeting(app);
  client.sendAudio(SENTENCE_FRAMES);
  await client.waitFor('notes.live', () => true, undefined, LIVE_WAIT_MS);
  client.send({ type: 'session.end' });
  const ended = await client.waitFor('session.ended');
  expect(ended.notes.variants[0]).toMatchObject({ status: 'pending' });

  // While the final notes are pending the draft is visible over REST.
  const notesPath = `/api/sessions/${started.sessionId}/notes`;
  const pending = await getJson<NotesResponse>(app, notesPath);
  expect(pending.notes.variants[0]?.status).toBe('pending');
  expect(pending.finalNotes).toEqual([]);
  expect(pending.liveNotes).toMatchObject({ kind: 'live', title: 'Mock live notes' });

  const failed = await client.waitFor('notes.status', ({ notes }) => notes.variants[0]?.status === 'failed', undefined, 8000);
  expect(failed.notes.variants[0]?.error).toMatchObject({ code: 'NOTES_FAILED', retryable: true });
  expect(client.ofType('notes.ready')).toEqual([]);

  // Markdown falls back to the labelled draft; the draft stays in the JSON response.
  const draft = await getDownload(app, `${notesPath}?format=md`, 'text/markdown');
  expect(draft.body).toContain('Mock live notes');
  expect(draft.body).toMatch(/Draft \(live notes\)|Taslak \(canlı notlar\)/);
  const json = await getJson<NotesResponse>(app, notesPath);
  expect(json.notes.variants[0]?.status).toBe('failed');
  expect(json.liveNotes).not.toBeNull();

  // Retry: accepted, pending again, and (the fault persists) failed again. Transcript downloads are unaffected.
  const retry = await request(app, notesPath, 'POST');
  expect(retry.status).toBe(202);
  expect(await retry.json()).toMatchObject({ notes: { variants: [{ status: 'pending' }] } });
  await expect.poll(async () => (await getJson<NotesResponse>(app, notesPath)).notes.variants[0]?.status, { timeout: 8000 }).toBe('failed');
  expect((await getDownload(app, ended.downloads.markdown, 'text/markdown')).body).toContain('## Transcript');
  await app.close();

  // Restart without the fault: the retry succeeds and replaces the draft fallback.
  const { app: recovered } = await boot({ dataDir });
  expect((await request(recovered, notesPath, 'POST')).status).toBe(202);
  await expect.poll(async () => (await getJson<NotesResponse>(recovered, notesPath)).notes.variants[0]?.status).toBe('ready');
  const fixed = await getDownload(recovered, `${notesPath}?format=md`, 'text/markdown');
  expect(fixed.body).toContain('# Mock notes');
  expect(fixed.body).not.toMatch(/Draft \(live notes\)|Taslak \(canlı notlar\)/);
}, 45_000);

it('fails only the translated variant when notes translation fails, and retries it via POST /notes/:lang', async () => {
  const { app, dataDir } = await boot({
    faults: { notesTranslateError: 'NOTES_TRANSLATION_FAILED' },
    env: { LIVE_NOTES: 'false' },
  });
  const { client, started } = await startMeeting(app, ['tr', 'en']);
  client.sendAudio(SENTENCE_FRAMES);
  await client.waitFor('transcript.final');
  client.send({ type: 'session.end' });
  const readyTr = await client.waitFor('notes.ready');
  expect(readyTr.notes.language).toBe('tr');
  const status = await client.waitFor('notes.status', ({ notes }) => notes.variants[1]?.status === 'failed', readyTr);
  expect(status.notes.variants[0]?.status).toBe('ready');
  expect(status.notes.variants[1]).toMatchObject({
    language: 'en', origin: 'translated', error: { code: 'NOTES_TRANSLATION_FAILED' },
  });
  expect(client.ofType('notes.ready')).toHaveLength(1);

  const notesPath = `/api/sessions/${started.sessionId}/notes`;
  const body = await getJson<NotesResponse>(app, notesPath);
  expect(body.finalNotes.map(({ language }) => language)).toEqual(['tr']);
  expect((await getDownload(app, `${notesPath}?format=md&lang=tr`, 'text/markdown')).body).toContain('# Mock notes');
  const transcript = await getDownload(app, started.downloads.markdown, 'text/markdown');
  expect(transcript.body).toContain('Toplantı notları');
  expect(transcript.body).not.toContain('Meeting notes —');

  // Retry while the fault persists: accepted, failed again, primary untouched.
  const retry = await request(app, `${notesPath}/en`, 'POST');
  expect(retry.status).toBe(202);
  await expect.poll(async () => (await getJson<NotesResponse>(app, notesPath)).notes.variants[1]?.status).toBe('failed');
  expect((await getJson<NotesResponse>(app, notesPath)).notes.variants[0]?.status).toBe('ready');
  await app.close();

  const { app: recovered } = await boot({ dataDir });
  expect((await request(recovered, `${notesPath}/en`, 'POST')).status).toBe(202);
  await expect.poll(async () => (await getJson<NotesResponse>(recovered, notesPath)).notes.variants[1]?.status).toBe('ready');
  const en = await getDownload(recovered, `${notesPath}?format=md&lang=en`, 'text/markdown');
  expect(en.body).toContain('# [en] Mock notes');
}, 20_000);

it('degrades then downs live notes on repeated failures without touching transcript or translation', async () => {
  const { app } = await boot({ faults: { liveNotesError: 'NOTES_FAILED' }, env: FAST_LIVE_NOTES });
  const { client } = await startMeeting(app);
  client.sendAudio(SENTENCE_FRAMES);
  const { segment } = await client.waitFor('transcript.final');
  await client.waitFor('translation.final', (message) => message.segmentId === segment.id);

  await client.waitFor('status', (message) => message.liveNotes === 'degraded', undefined, LIVE_WAIT_MS);
  await client.waitFor('status', (message) => message.liveNotes === 'down', undefined, 30_000);
  expect(client.ofType('notes.live')).toEqual([]);
  expect(client.ofType('error')).toEqual([]);

  // The meeting still works and the final notes are produced.
  client.sendAudio(SENTENCE_FRAMES);
  await client.waitFor('transcript.final', ({ segment: next }) => next.index === 1);
  client.send({ type: 'session.end' });
  await client.waitFor('notes.ready');
  expect(client.ofType('translation.failed')).toEqual([]);
}, 60_000);

it('reports an empty meeting as TRANSCRIPT_EMPTY without notes or downloads of notes', async () => {
  const { app } = await boot({ env: FAST_LIVE_NOTES });
  const { client, started } = await startMeeting(app);
  client.send({ type: 'session.end' });
  const ended = await client.waitFor('session.ended');
  expect(ended.segmentCount).toBe(0);
  expect(ended.notes.variants[0]).toMatchObject({
    status: 'failed', error: { code: 'TRANSCRIPT_EMPTY', retryable: false },
  });
  expect(client.ofType('notes.ready')).toEqual([]);
  expect(client.ofType('notes.live')).toEqual([]);

  const notesPath = `/api/sessions/${started.sessionId}/notes`;
  const body = await getJson<NotesResponse>(app, notesPath);
  expect(body).toMatchObject({ finalNotes: [], liveNotes: null });
  await expectApiError(await request(app, `${notesPath}?format=md`), 404, 'NOT_FOUND');
  expect((await getDownload(app, ended.downloads.markdown, 'text/markdown')).body).toContain('## Transcript');
});

it('answers the REST error matrix (400 / 404 / 409)', async () => {
  const { app } = await boot({ faults: { notesError: 'NOTES_FAILED' }, env: { LIVE_NOTES: 'false' } });
  const { client, started } = await startMeeting(app);
  const base = `/api/sessions/${started.sessionId}/notes`;

  // Active meeting: nothing to download, no regeneration.
  await expectApiError(await request(app, `${base}?format=md`), 404, 'NOT_FOUND');
  await expectApiError(await request(app, base, 'POST'), 409, 'INVALID_STATE');
  await expectApiError(await request(app, `${base}/en`, 'POST'), 409, 'INVALID_STATE');
  expect(await getJson<NotesResponse>(app, base)).toMatchObject({ finalNotes: [], liveNotes: null });

  // Unknown or malformed session ids.
  for (const id of [UNKNOWN_ID, 'not-a-uuid']) {
    await expectApiError(await request(app, `/api/sessions/${id}/notes`), 404, 'NOT_FOUND');
    await expectApiError(await request(app, `/api/sessions/${id}/notes?format=md`), 404, 'NOT_FOUND');
    await expectApiError(await request(app, `/api/sessions/${id}/notes`, 'POST'), 404, 'NOT_FOUND');
    await expectApiError(await request(app, `/api/sessions/${id}/notes/en`, 'POST'), 404, 'NOT_FOUND');
  }

  // Bad query parameters.
  await expectApiError(await request(app, `${base}?format=pdf`), 400, 'INVALID_MESSAGE');
  await expectApiError(await request(app, `${base}?format=md&lang=xx`), 400, 'INVALID_MESSAGE');

  // Ended meeting whose primary notes failed.
  client.sendAudio(SENTENCE_FRAMES);
  await client.waitFor('transcript.final');
  client.send({ type: 'session.end' });
  await client.waitFor('notes.status', ({ notes }) => notes.variants[0]?.status === 'failed');
  await expectApiError(await request(app, `${base}/en`, 'POST'), 409, 'INVALID_STATE');
  await expectApiError(await request(app, `${base}/de`, 'POST'), 400, 'UNSUPPORTED_LANGUAGE');
  await expectApiError(await request(app, `${base}/xx`, 'POST'), 400, 'UNSUPPORTED_LANGUAGE');

  // The v1 summary routes are removed.
  const summary = `/api/sessions/${started.sessionId}/summary`;
  expect((await request(app, summary)).status).toBe(404);
  expect((await request(app, summary, 'POST')).status).toBe(404);
});

it('rejects invalid notesLanguages and a stale protocol version at session.start', async () => {
  const { app } = await boot();
  const start = async (config: Record<string, unknown>, protocolVersion: number = PROTOCOL_VERSION) => {
    const client = await MeetingClient.connect(app);
    client.socket.send(JSON.stringify({
      type: 'session.start',
      protocolVersion,
      config: { sourceLanguage: 'tr', targetLanguage: 'en', bidirectional: true, audioSources: ['mic'], ...config },
      audio: AUDIO_FORMAT,
    }));
    return await client.waitFor('error');
  };

  for (const notesLanguages of [['de'], ['tr', 'tr'], ['tr', 'en', 'de']]) {
    expect(await start({ notesLanguages })).toMatchObject({ error: { code: 'UNSUPPORTED_LANGUAGE' }, fatal: true });
  }
  expect(await start({}, 1)).toMatchObject({ error: { code: 'UNSUPPORTED_PROTOCOL_VERSION' }, fatal: true });

  // Omitted and empty lists fall back to the default rule (tr ∈ {source, target} → ["tr"]).
  for (const notesLanguages of [undefined, []]) {
    const { started } = await startMeeting(app, notesLanguages);
    expect(started.config.notesLanguages).toEqual(['tr']);
  }
  const reversed = await startMeeting(app, ['en', 'tr']);
  expect(reversed.started.config.notesLanguages).toEqual(['en', 'tr']);
});
