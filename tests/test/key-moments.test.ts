import { expect, it } from 'vitest';
import { boot, getDownload, startMeeting } from './meeting-harness';

const SENTENCE_FRAMES = 30;

/** Key moments with the mock services (ARCHITECTURE §22.3, issue #10). */

it('v3: the final notes carry moments timed from the transcript, the translated variant keeps times and ids, the exports show them', async () => {
  const { app } = await boot();
  const { client } = await startMeeting(app, ['tr', 'en'], { protocolVersion: 3 });
  client.sendAudio(SENTENCE_FRAMES * 3);
  await client.waitFor('transcript.final', ({ segment }) => segment.index === 2, undefined, 8000);
  const segments = client.ofType('transcript.final').map(({ segment }) => segment);

  client.send({ type: 'session.end' });
  const ended = await client.waitFor('session.ended');
  await client.waitFor('notes.status', ({ notes }) => notes.variants.every(({ status }) => status === 'ready'), undefined, 8000);

  const [tr, en] = ['tr', 'en'].map((language) => client.ofType('notes.ready').find(({ notes }) => notes.language === language)!.notes);
  expect(tr!.moments!.length).toBeGreaterThanOrEqual(1);
  for (const moment of tr!.moments!) {
    const first = segments.find((s) => s.id === moment.sourceSegmentIds[0])!;
    expect(moment.atMs).toBe(first.startMs);
  }
  // sorted by time
  expect(tr!.moments!.map((m) => m.atMs)).toEqual([...tr!.moments!.map((m) => m.atMs)].sort((a, b) => a - b));

  expect(en!.moments).toHaveLength(tr!.moments!.length);
  en!.moments!.forEach((m, i) => {
    expect(m.atMs).toBe(tr!.moments![i]!.atMs);
    expect(m.kind).toBe(tr!.moments![i]!.kind);
    expect(m.sourceSegmentIds).toEqual(tr!.moments![i]!.sourceSegmentIds);
    expect(m.text).toBe(`[en] ${tr!.moments![i]!.text}`);
  });

  const markdown = (await getDownload(app, ended.downloads.markdown, 'text/markdown')).body;
  expect(markdown).toContain('### Önemli anlar');
  expect(markdown).toContain('### Key moments');
  expect(markdown).toMatch(/^- 00:00:00 .+/m);
  const text = (await getDownload(app, ended.downloads.text, 'text/plain')).body;
  expect(text).toContain('Önemli anlar:');
}, 20_000);

it('v3 live notes carry moments too', async () => {
  const { app } = await boot({ env: { LIVE_NOTES_INTERVAL_MS: '1000', LIVE_NOTES_MIN_NEW_SEGMENTS: '1' } });
  const { client } = await startMeeting(app, ['tr'], { protocolVersion: 3 });
  client.sendAudio(SENTENCE_FRAMES * 2);
  const live = await client.waitFor('notes.live', undefined, undefined, 15_000);
  expect(live.notes.moments!.length).toBeGreaterThanOrEqual(1);
  expect(live.notes.moments![0]).toMatchObject({ kind: 'key', atMs: expect.any(Number) });
}, 25_000);

it('a v2 connection never sees moments: not in notes.ready, not in notes.live, not anywhere in the frames', async () => {
  const { app } = await boot({ env: { LIVE_NOTES_INTERVAL_MS: '1000', LIVE_NOTES_MIN_NEW_SEGMENTS: '1' } });
  const { client } = await startMeeting(app, ['tr'], { protocolVersion: 2 });
  client.sendAudio(SENTENCE_FRAMES * 2);
  await client.waitFor('notes.live', undefined, undefined, 15_000);
  client.send({ type: 'session.end' });
  const { notes } = await client.waitFor('notes.ready', undefined, undefined, 8000);
  expect(notes).not.toHaveProperty('moments');
  expect(client.rawFrames.join('\n')).not.toContain('"moments"');
}, 30_000);
