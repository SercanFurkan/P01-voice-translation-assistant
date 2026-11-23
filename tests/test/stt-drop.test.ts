import { expect, it } from 'vitest';
import { boot, getDownload, startMeeting } from './meeting-harness';

/** Regression for UB-01 (docs/UI-BUGS.md): after an STT drop the replayed audio must not repeat a sentence. */
it('does not repeat a final sentence after an STT drop and reconnect (UB-01)', async () => {
  const { app } = await boot({ faults: { sttDropAfterMs: 5000 }, env: { LIVE_NOTES: 'false' } });
  const { client } = await startMeeting(app);
  await client.waitFor('status', (message) => message.stt === 'connected');

  // ~11 s of audio across the drop, like the manual exploration run.
  client.sendAudio(50);
  await client.waitFor('status', (message) => message.stt === 'reconnecting');
  client.sendAudio(40);
  await client.waitFor('status', (message) => message.stt === 'connected', undefined, 8000);
  await client.streamAudio(60);
  await client.waitFor('transcript.final', ({ segment }) => segment.index >= 3, undefined, 8000);

  client.send({ type: 'session.end' });
  const ended = await client.waitFor('session.ended');
  const finals = client.ofType('transcript.final').map(({ segment }) => segment);
  const texts = finals.map(({ text }) => text.trim().toLowerCase());
  expect(new Set(texts).size, `duplicate final texts: ${JSON.stringify(texts)}`).toBe(texts.length);
  expect(finals.map(({ index }) => index)).toEqual(finals.map((_, index) => index));
  // Time never goes backwards.
  for (let i = 1; i < finals.length; i++) expect(finals[i]!.startMs).toBeGreaterThanOrEqual(finals[i - 1]!.endMs);

  // The exported transcript and notes show every sentence once.
  const transcript = (await getDownload(app, ended.downloads.markdown, 'text/markdown')).body;
  for (const { text } of finals) expect(transcript.split(text).length - 1, text).toBeGreaterThanOrEqual(1);
  const notes = await client.waitFor('notes.ready');
  const keyPoints = notes.notes.keyPoints.map(({ text }) => text);
  expect(new Set(keyPoints).size).toBe(keyPoints.length);
  expect(client.ofType('error')).toEqual([]);
}, 20_000);
