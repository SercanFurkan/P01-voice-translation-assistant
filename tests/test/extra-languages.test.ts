import { expect, it } from 'vitest';
import type { ServerMessageV3 } from '@p01/shared';
import { boot, getDownload, MeetingClient, startMeeting } from './meeting-harness';

const SENTENCE_FRAMES = 30;
const SENTENCES = 3;

/** Extra target languages with the mock services (ARCHITECTURE §22.1, issue #10). */

it('2 extra languages: every final gets 3 translations and the primary pipelineMs stays under 3000 ms', async () => {
  const { app } = await boot({ faults: { translateDelayMs: 150 } });
  const { client, started } = await startMeeting(app, undefined, { protocolVersion: 3, config: { extraTargetLanguages: ['de', 'fr'] } });
  expect(started.config.extraTargetLanguages).toEqual(['de', 'fr']);

  client.sendAudio(SENTENCE_FRAMES * SENTENCES);
  await client.waitFor('transcript.final', ({ segment }) => segment.index === SENTENCES - 1, undefined, 8000);
  const segmentIds = client.ofType('transcript.final').map(({ segment }) => segment.id);
  for (const id of segmentIds) {
    // the primary is en or tr (bidirectional), the extras are de and fr
    await client.waitFor('translation.final', (m) => m.segmentId === id && m.language !== 'de' && m.language !== 'fr', undefined, 8000);
    for (const language of ['de', 'fr']) {
      await client.waitFor('translation.final', (m) => m.segmentId === id && m.language === language, undefined, 8000);
    }
  }

  const finals = client.ofType('translation.final');
  const primary = finals.filter((m) => m.language !== 'de' && m.language !== 'fr');
  expect(primary).toHaveLength(SENTENCES);
  expect(finals).toHaveLength(SENTENCES * 3);
  expect(primary.every((m) => m.pipelineMs < 3000)).toBe(true);
  expect(finals.find((m) => m.language === 'de')!.text).toMatch(/^\[de\] /);

  const withExtras = client.ofType('transcript.final')[0]!.segment.extraTranslations;
  expect(withExtras?.map((t) => t.language)).toEqual(['de', 'fr']);

  client.send({ type: 'session.end' });
  const ended = await client.waitFor('session.ended');
  const markdown = (await getDownload(app, ended.downloads.markdown, 'text/markdown')).body;
  expect(markdown).toMatch(/> \*\*\(de\)\*\* \[de\] /);
  expect(markdown).toMatch(/> \*\*\(fr\)\*\* \[fr\] /);
  const text = (await getDownload(app, ended.downloads.text, 'text/plain')).body;
  expect(text).toMatch(/\(de\) \[de\] /);
}, 20_000);

it('a v2 connection never sees an extra translation, even when the config asks for them', async () => {
  const { app } = await boot();
  const { client, started } = await startMeeting(app, undefined, { protocolVersion: 2, config: { extraTargetLanguages: ['de'] } });
  expect(started.config).not.toHaveProperty('extraTargetLanguages');
  client.sendAudio(SENTENCE_FRAMES * 2);
  await client.waitFor('translation.final', (m) => m.segmentId === 'seg-000002', undefined, 8000);
  client.send({ type: 'session.end' });
  await client.waitFor('session.ended');
  const frames = client.rawFrames.join('\n');
  expect(frames).not.toMatch(/extraTranslations|extraTargetLanguages|"language":"de"/);
  expect(client.ofType('translation.final').every((m) => m.language === 'en' || m.language === 'tr')).toBe(true); // bidirectional primary only
});

it('a v2 connection that resumes a v3 session with extras sees only the primary stream', async () => {
  const { app } = await boot({ graceMs: 10_000 });
  const { client, started } = await startMeeting(app, undefined, { protocolVersion: 3, config: { extraTargetLanguages: ['de'] } });
  client.sendAudio(SENTENCE_FRAMES * 2);
  await client.waitFor('translation.final', (m) => m.segmentId === 'seg-000002' && m.language === 'de', undefined, 8000);
  await client.disconnect();

  const resumed = await MeetingClient.connect(app);
  resumed.resume(started, 2);
  const snapshot = await resumed.waitFor('session.snapshot');
  expect(JSON.stringify(snapshot)).not.toMatch(/extraTranslations|extraTargetLanguages/);
  resumed.sendAudio(SENTENCE_FRAMES);
  await resumed.waitFor('translation.final', (m) => m.segmentId === 'seg-000003', undefined, 8000);
  resumed.send({ type: 'session.end' });
  await resumed.waitFor('session.ended');
  expect(resumed.rawFrames.join('\n')).not.toMatch(/"language":"de"|extraTranslations/);
}, 20_000);

it.each([
  ['a duplicate', ['de', 'de']],
  ['three extras', ['de', 'fr', 'es']],
  ['the target language', ['en']],
  ['the source language', ['tr']],
])('session.start with %s is a fatal UNSUPPORTED_LANGUAGE and starts nothing', async (_name, extra) => {
  const { app } = await boot();
  const client = await MeetingClient.connect(app);
  const messages: ServerMessageV3[] = client.messages;
  client.send({
    type: 'session.start',
    protocolVersion: 3,
    config: { sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['mic'], extraTargetLanguages: extra },
    audio: { encoding: 'pcm_s16le', sampleRate: 16000, channels: 1 },
  } as never);
  const error = await client.waitFor('error');
  expect(error).toMatchObject({ fatal: true, error: { code: 'UNSUPPORTED_LANGUAGE' } });
  expect(messages.some((m) => m.type === 'session.started')).toBe(false);
});

it('a failing extra language is reported with its language and can be retried on v3', async () => {
  // every 2nd translation call fails: call 1 = primary, call 2 = the German extra
  const { app } = await boot({ faults: { translateFailEvery: 2 } });
  const { client } = await startMeeting(app, undefined, { protocolVersion: 3, config: { extraTargetLanguages: ['de'] } });
  client.sendAudio(SENTENCE_FRAMES);
  const failed = await client.waitFor('translation.failed', (m) => m.language === 'de', undefined, 8000);
  expect(failed).toMatchObject({ segmentId: 'seg-000001', language: 'de', error: { retryable: true } });
  await client.waitFor('translation.final', (m) => m.language === 'en' && m.segmentId === 'seg-000001', undefined, 8000);
  client.send({ type: 'translation.retry', segmentId: 'seg-000001', language: 'de' } as never);
  await client.waitFor('translation.final', (m) => m.language === 'de' && m.segmentId === 'seg-000001', undefined, 8000);
}, 20_000);
