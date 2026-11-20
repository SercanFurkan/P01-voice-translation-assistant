import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AppHandle } from '@p01/backend';
import type { SessionInfoResponse, SummaryResponse } from '@p01/shared';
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

it('streams audio and exports the translated meeting and summary', async () => {
  const { app, dataDir } = await boot();
  const { client, started } = await startMeeting(app);
  const { sessionId } = started;
  const sessionDir = join(dataDir, 'sessions', sessionId);
  expect(started.services).toMatchObject({
    stt: { mode: 'mock' }, translator: { mode: 'mock' }, summarizer: { mode: 'mock' },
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
  expect(ended).toMatchObject({ sessionId, reason: 'user', segmentCount: 1, summaryStatus: 'pending', downloads: started.downloads });
  const { summary } = await client.waitFor('summary.ready');
  expect(summary).toMatchObject({ sessionId, title: 'Mock summary', keyPoints: [segment.text] });
  const sequence = ['session.started', 'transcript.partial', 'transcript.final', 'translation.final', 'session.ended', 'summary.ready'];
  expect(client.messages.map(({ type }) => type).filter((type, index, all) =>
    sequence.includes(type) && all.indexOf(type) === index,
  )).toEqual(sequence);
  expect(client.ofType('error')).toEqual([]);

  expect(JSON.parse(await readFile(join(sessionDir, 'session.json'), 'utf8'))).toMatchObject({
    sessionId, state: 'ended', endReason: 'user', segmentCount: 1, summaryStatus: 'ready',
  });
  const eventLog = await readFile(join(sessionDir, 'segments.jsonl'), 'utf8');
  expect(eventLog.trimEnd().split('\n').map((line) => JSON.parse(line))).toMatchObject([
    { kind: 'segment', ...segment },
    { kind: 'translation', segmentId: segment.id, status: 'done', text: translation.text },
  ]);
  const markdown = await download(app, ended.downloads.markdown, 'text/markdown');
  const text = await download(app, ended.downloads.text, 'text/plain');
  expect(markdown).toBe(await readFile(join(sessionDir, 'transcript.md'), 'utf8'));
  expect(markdown).toContain(`## Transcript\n\n**[00:00:00] (tr)** ${segment.text}\n> **(en)** ${translation.text}`);
  expect(markdown).toContain('## Summary\n\n**Mock summary**');
  expect(text).toBe(await readFile(join(sessionDir, 'transcript.txt'), 'utf8'));
  expect(text).toContain(translation.text);
  expect(text).toContain('SUMMARY: Mock summary');

  const summaryPath = `/api/sessions/${sessionId}/summary`;
  expect(await json<SummaryResponse>(app, summaryPath)).toEqual({ status: 'ready', summary });
  expect(JSON.parse(await readFile(join(sessionDir, 'summary.json'), 'utf8'))).toEqual(summary);
  const summaryMarkdown = await download(app, `${summaryPath}?format=md`, 'text/markdown');
  expect(summaryMarkdown).toBe(await readFile(join(sessionDir, 'summary.md'), 'utf8'));
  expect(summaryMarkdown).toContain(`# ${summary.title}\n`);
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

it('publishes a summary failure and retries over REST before and after recovery', async () => {
  const { app, dataDir } = await boot({ faults: { summaryError: 'SUMMARY_FAILED' } });
  const { client, started } = await startMeeting(app);
  client.sendAudio(SENTENCE_FRAMES);
  const { text } = await client.waitFor('translation.final');
  client.send({ type: 'session.end' });
  const ended = await client.waitFor('session.ended');
  const failed = await client.waitFor('summary.failed');
  expect(failed).toMatchObject({ sessionId: started.sessionId, error: { code: 'SUMMARY_FAILED', retryable: true } });
  expect(await download(app, ended.downloads.markdown, 'text/markdown')).toContain(text);

  const summaryPath = `/api/sessions/${started.sessionId}/summary`;
  const retry = await request(app, summaryPath, 'POST');
  expect(retry.status).toBe(202);
  expect(await retry.json()).toEqual({ status: 'pending' });
  expect(await client.waitFor('summary.failed', () => true, failed)).toEqual(failed);
  await app.close();

  // The mock error applies to every call. Restart without the fault and retry the persisted meeting.
  const { app: recovered } = await boot({ dataDir });
  expect(await json<SummaryResponse>(recovered, summaryPath)).toEqual({ status: 'failed', error: failed.error });
  const recovery = await request(recovered, summaryPath, 'POST');
  expect(recovery.status).toBe(202);
  expect(await recovery.json()).toEqual({ status: 'pending' });
  await expect.poll(async () => {
    const response = await request(recovered, summaryPath);
    return response.json();
  }).toMatchObject({ status: 'ready', summary: { sessionId: started.sessionId, title: 'Mock summary' } });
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
    summaryStatus: 'not_started',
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

it('auto-ends a disconnected meeting when its resume grace expires', async () => {
  const { app, dataDir } = await boot({ graceMs: 100 });
  const { client, started } = await startMeeting(app);
  client.sendAudio(SENTENCE_FRAMES);
  const { text } = await client.waitFor('translation.final');
  await client.disconnect();

  const sessionPath = `/api/sessions/${started.sessionId}`;
  await expect.poll(() => json<SessionInfoResponse>(app, sessionPath)).toMatchObject({
    state: 'ended', segmentCount: 1, summaryStatus: 'ready',
  });
  const record = join(dataDir, 'sessions', started.sessionId, 'session.json');
  await expect.poll(async () => JSON.parse(await readFile(record, 'utf8'))).toMatchObject({
    endReason: 'resume_timeout', summaryStatus: 'ready',
  });
  const transcript = await download(app, started.downloads.markdown, 'text/markdown');
  expect(transcript).toContain(text);
  expect(transcript).toContain('## Summary');

  const stale = await MeetingClient.connect(app);
  stale.resume(started);
  expect(await stale.waitFor('error')).toMatchObject({ error: { code: 'SESSION_ENDED' }, fatal: true });
});
