import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AppHandle } from '@p01/backend';
import type { NotesResponse, SessionInfoResponse } from '@p01/shared';
import { expect, it } from 'vitest';
import { boot, MeetingClient, request, startMeeting } from './meeting-harness';

const SENTENCE_FRAMES = 30;

async function json<T>(app: AppHandle, path: string): Promise<T> {
  const response = await request(app, path);
  expect(response.status).toBe(200);
  return await response.json() as T;
}

async function download(app: AppHandle, path: string, contentType: string) {
  const response = await request(app, path);
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toBe(`${contentType}; charset=utf-8`);
  expect(response.headers.get('content-disposition')).toMatch(/^attachment; filename=".+"$/);
  return response.text();
}

it.each(['db', 'files'] as const)('streams audio and exports the translated meeting and notes (%s storage)', async (backend) => {
  const files = backend === 'files';
  const { app, dataDir } = await boot({ env: { STORAGE_BACKEND: backend } });
  const { client, started } = await startMeeting(app);
  const { sessionId } = started;
  const sessionDir = join(dataDir, 'sessions', sessionId);
  expect(started.services).toMatchObject({
    stt: { mode: 'mock' }, translator: { mode: 'mock' }, notes: { mode: 'mock' }, liveNotes: { mode: 'mock' },
  });

  await client.streamAudio(SENTENCE_FRAMES);
  const partial = await client.waitFor('transcript.partial', (message) => message.text.length > 0);
  const { segment } = await client.waitFor('transcript.final');
  const translation = await client.waitFor('translation.final');
  expect(segment).toMatchObject({ id: partial.segmentId, index: 0, language: 'tr', startMs: 0, endMs: 3000 });
  expect(segment.text).toContain(partial.text);
  expect(translation).toMatchObject({ segmentId: segment.id, language: 'en', text: `[en] ${segment.text}` });
  expect(translation.pipelineMs).toBeGreaterThan(0);
  expect(translation.pipelineMs).toBeLessThan(3000);

  client.send({ type: 'session.end' });
  const ended = await client.waitFor('session.ended');
  expect(ended).toMatchObject({ sessionId, reason: 'user', segmentCount: 1, downloads: started.downloads });
  expect(ended.notes.variants).toEqual([{ language: 'tr', origin: 'generated', status: 'pending', error: null }]);
  const { notes } = await client.waitFor('notes.ready');
  expect(notes).toMatchObject({
    sessionId, kind: 'final', language: 'tr', origin: 'generated', title: 'Mock notes', keyPoints: [{ text: segment.text }],
  });
  const status = await client.waitFor('notes.status', (message) => message.notes.variants[0]?.status === 'ready');
  expect(client.messages.indexOf(status)).toBeGreaterThan(client.messages.indexOf(client.ofType('notes.ready')[0]!));
  const sequence = ['session.started', 'transcript.partial', 'transcript.final', 'translation.final', 'session.ended', 'notes.ready'];
  expect(client.messages.map(({ type }) => type).filter((type, index, all) =>
    sequence.includes(type) && all.indexOf(type) === index,
  )).toEqual(sequence);
  expect(client.ofType('error')).toEqual([]);

  if (files) {
    expect(JSON.parse(await readFile(join(sessionDir, 'session.json'), 'utf8'))).toMatchObject({
      sessionId, state: 'ended', endReason: 'user', segmentCount: 1,
      notes: { variants: [{ language: 'tr', status: 'ready' }] },
    });
    const eventLog = await readFile(join(sessionDir, 'segments.jsonl'), 'utf8');
    expect(eventLog.trimEnd().split('\n').map((line) => JSON.parse(line))).toMatchObject([
      { kind: 'segment', ...segment },
      { kind: 'translation', segmentId: segment.id, status: 'done', text: translation.text },
    ]);
  } else {
    // db backend: no per-session folder is ever created.
    await expect(access(sessionDir)).rejects.toThrow();
    expect(await json<SessionInfoResponse>(app, `/api/sessions/${sessionId}`)).toMatchObject({
      state: 'ended', segmentCount: 1, notes: { variants: [{ language: 'tr', status: 'ready' }] },
    });
  }
  const markdown = await download(app, ended.downloads.markdown, 'text/markdown');
  const text = await download(app, ended.downloads.text, 'text/plain');
  if (files) expect(markdown).toBe(await readFile(join(sessionDir, 'transcript.md'), 'utf8'));
  expect(markdown).toContain(`**[00:00:00] (tr)** ${segment.text}\n> **(en)** ${translation.text}`);
  expect(markdown).toContain('Mock notes');
  if (files) expect(text).toBe(await readFile(join(sessionDir, 'transcript.txt'), 'utf8'));
  expect(text).toContain(translation.text);
  expect(text).toContain('NOTES (');

  const notesPath = `/api/sessions/${sessionId}/notes`;
  const body = await json<NotesResponse>(app, notesPath);
  // The REST notes carry the additive `moments` (§22.3) that the v2 WebSocket message never has; everything else is the same.
  const { moments, ...storedNotes } = body.finalNotes[0]!;
  expect([storedNotes]).toEqual([notes]);
  expect(moments?.length).toBeGreaterThanOrEqual(1);
  expect(body.finalNotes).toHaveLength(1);
  expect(body.notes.variants[0]).toMatchObject({ language: 'tr', status: 'ready' });
  if (files) expect(JSON.parse(await readFile(join(sessionDir, 'notes.json'), 'utf8'))).toMatchObject({ version: 1, final: [notes] });
  const notesMarkdown = await download(app, `${notesPath}?format=md`, 'text/markdown');
  if (files) expect(notesMarkdown).toBe(await readFile(join(sessionDir, 'notes.md'), 'utf8'));
  expect(notesMarkdown).toContain(`# ${notes.title}\n`);
  expect(await download(app, ended.downloads.notes, 'text/markdown')).toBe(notesMarkdown);
}, 10_000);

it('replays audio across an STT drop without gaps or duplicate finals', async () => {
  const { app } = await boot({ faults: { sttDropAfterMs: 5000 } });
  const { client } = await startMeeting(app);
  await client.waitFor('status', (message) => message.stt === 'connected');
  client.sendAudio(50);
  const reconnecting = await client.waitFor('status', (message) => message.stt === 'reconnecting');

  // Only half of the second sentence reached the dropped stream. The remaining audio arrives during recovery.
  client.sendAudio(40);
  client.send({ type: 'ping', t: 1 });
  const pong = await client.waitFor('pong', (message) => message.t === 1);
  const connected = await client.waitFor('status', (message) => message.stt === 'connected', reconnecting);
  expect(client.messages.indexOf(pong)).toBeLessThan(client.messages.indexOf(connected));

  await client.waitFor('transcript.final', ({ segment }) => segment.index === 2);
  client.send({ type: 'session.end' });
  const ended = await client.waitFor('session.ended');
  expect(ended.segmentCount).toBe(3);
  const finals = client.ofType('transcript.final').map(({ segment }) => segment);
  expect(finals.map(({ index, startMs, endMs }) => [index, startMs, endMs])).toEqual([
    [0, 0, 3000], [1, 3000, 6000], [2, 6000, 9000],
  ]);
  const finalIds = finals.map(({ id }) => id);
  expect(new Set(finalIds).size).toBe(3);
  expect(client.ofType('translation.final').map(({ segmentId }) => segmentId).sort()).toEqual(finalIds.sort());
  expect(client.ofType('transcript.partial')).toContainEqual(expect.objectContaining({ text: '' }));
  expect(client.ofType('error')).toEqual([]);
});

it('retries a failed translation and rejects retry of a provider refusal', async () => {
  const { app } = await boot({ faults: { translateFailEvery: 2, translateRefuseEvery: 4 } });
  const { client } = await startMeeting(app);

  client.sendAudio(SENTENCE_FRAMES);
  await client.waitFor('translation.final');
  client.sendAudio(SENTENCE_FRAMES);
  const failed = await client.waitFor('translation.failed');
  const { segment: retrySegment } = await client.waitFor('transcript.final', ({ segment }) => segment.index === 1);
  expect(failed).toMatchObject({ segmentId: retrySegment.id, error: { code: 'TRANSLATION_FAILED', retryable: true } });
  client.send({ type: 'translation.retry', segmentId: failed.segmentId });
  const retried = await client.waitFor('translation.final', (message) => message.segmentId === failed.segmentId);
  expect(retried.text).toBe(`[tr] ${retrySegment.text}`);

  client.sendAudio(SENTENCE_FRAMES);
  const refused = await client.waitFor('translation.failed', (message) => message.error.code === 'TRANSLATION_REFUSED');
  const { segment: refusedSegment } = await client.waitFor('transcript.final', ({ segment }) => segment.index === 2);
  expect(refused).toMatchObject({ segmentId: refusedSegment.id, error: { retryable: false } });
  client.send({ type: 'translation.retry', segmentId: refused.segmentId });
  expect(await client.waitFor('error')).toMatchObject({ error: { code: 'INVALID_STATE' }, fatal: false });

  client.send({ type: 'session.end' });
  const ended = await client.waitFor('session.ended');
  const transcript = await download(app, ended.downloads.markdown, 'text/markdown');
  expect(transcript).toContain(retried.text);
  expect(transcript).toContain(`${refusedSegment.text}\n> **(en)** [translation unavailable]`);
  expect(client.ofType('translation.failed')).toEqual([failed, refused]);
  expect(client.ofType('translation.final')).toHaveLength(2);
});

it('publishes a notes failure and retries over REST before and after recovery', async () => {
  const { app, dataDir } = await boot({ faults: { notesError: 'NOTES_FAILED' } });
  const { client, started } = await startMeeting(app);
  client.sendAudio(SENTENCE_FRAMES);
  const { text } = await client.waitFor('translation.final');
  client.send({ type: 'session.end' });
  const ended = await client.waitFor('session.ended');
  const failed = await client.waitFor('notes.status', (message) => message.notes.variants[0]?.status === 'failed');
  const error = failed.notes.variants[0]!.error;
  expect(error).toMatchObject({ code: 'NOTES_FAILED', retryable: true });
  expect(client.ofType('notes.ready')).toEqual([]);
  expect(await download(app, ended.downloads.markdown, 'text/markdown')).toContain(text);

  const notesPath = `/api/sessions/${started.sessionId}/notes`;
  const retry = await request(app, notesPath, 'POST');
  expect(retry.status).toBe(202);
  expect(await retry.json()).toMatchObject({ notes: { variants: [{ language: 'tr', status: 'pending' }] } });
  await expect.poll(async () => (await json<NotesResponse>(app, notesPath)).notes.variants[0]?.status).toBe('failed');
  await app.close();

  // The mock error applies to every call. Restart without the fault and retry the persisted meeting.
  const { app: recovered } = await boot({ dataDir });
  const afterRestart = await json<NotesResponse>(recovered, notesPath);
  expect(afterRestart.notes.variants[0]).toMatchObject({ status: 'failed', error });
  const recovery = await request(recovered, notesPath, 'POST');
  expect(recovery.status).toBe(202);
  await expect.poll(async () => (await json<NotesResponse>(recovered, notesPath)).notes.variants[0]?.status).toBe('ready');
  expect((await json<NotesResponse>(recovered, notesPath)).finalNotes[0]).toMatchObject({
    sessionId: started.sessionId, title: 'Mock notes',
  });
  expect(await download(recovered, ended.downloads.markdown, 'text/markdown')).toContain(text);
});

it('resumes a disconnected meeting with its final segments and translations', async () => {
  const { app } = await boot({ graceMs: 10_000 });
  const { client, started } = await startMeeting(app);
  client.sendAudio(SENTENCE_FRAMES);
  const { segment } = await client.waitFor('transcript.final');
  const translation = await client.waitFor('translation.final');
  await client.disconnect();
  await expect.poll(() => json<SessionInfoResponse>(app, `/api/sessions/${started.sessionId}`)).toMatchObject({
    state: 'detached', segmentCount: 1,
  });

  const resumed = await MeetingClient.connect(app);
  resumed.resume(started);
  const snapshot = await resumed.waitFor('session.snapshot');
  expect(resumed.messages[0]).toBe(snapshot);
  expect(snapshot).toEqual({
    type: 'session.snapshot',
    sessionId: started.sessionId,
    startedAt: started.startedAt,
    state: 'active',
    config: started.config,
    segments: [{ ...segment, translation: { status: 'done', language: translation.language, text: translation.text } }],
    partial: null,
    notes: { variants: [{ language: 'tr', origin: 'generated', status: 'not_started', error: null }] },
    liveNotes: null,
    finalNotes: [],
    services: started.services,
    downloads: started.downloads,
  });

  await resumed.waitFor('status', (message) => message.state === 'active' && message.stt === 'connected');
  resumed.sendAudio(SENTENCE_FRAMES);
  const next = await resumed.waitFor('transcript.final');
  expect(next.segment).toMatchObject({ index: 1, startMs: segment.endMs, endMs: segment.endMs + 3000 });
  const nextTranslation = await resumed.waitFor('translation.final');
  expect(nextTranslation.segmentId).toBe(next.segment.id);
  resumed.send({ type: 'session.end' });
  expect(await resumed.waitFor('session.ended')).toMatchObject({ sessionId: started.sessionId, segmentCount: 2 });
});

it.each(['db', 'files'] as const)('auto-ends a disconnected meeting when its resume grace expires (%s storage)', async (backend) => {
  const { app, dataDir } = await boot({ graceMs: 100, env: { STORAGE_BACKEND: backend } });
  const { client, started } = await startMeeting(app);
  client.sendAudio(SENTENCE_FRAMES);
  const { text } = await client.waitFor('translation.final');
  await client.disconnect();

  const sessionPath = `/api/sessions/${started.sessionId}`;
  await expect.poll(() => json<SessionInfoResponse>(app, sessionPath)).toMatchObject({
    state: 'ended', segmentCount: 1, notes: { variants: [{ status: 'ready' }] },
  });
  if (backend === 'files') {
    const record = join(dataDir, 'sessions', started.sessionId, 'session.json');
    await expect.poll(async () => JSON.parse(await readFile(record, 'utf8'))).toMatchObject({
      endReason: 'resume_timeout', notes: { variants: [{ status: 'ready' }] },
    });
  }
  const transcript = await download(app, started.downloads.markdown, 'text/markdown');
  expect(transcript).toContain(text);
  expect(transcript).toContain('Mock notes');

  const stale = await MeetingClient.connect(app);
  stale.resume(started);
  expect(await stale.waitFor('error')).toMatchObject({ error: { code: 'SESSION_ENDED' }, fatal: true });
});
