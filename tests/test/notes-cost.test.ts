import { createSpeechServices } from '@p01/speech';
import type { SpeechServices } from '@p01/shared';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { boot, FAST_LIVE_NOTES, request, startMeeting } from './meeting-harness';

const SENTENCE_FRAMES = 30;
const LIVE_INTERVAL_MS = 1000;

/** Mock services whose LLM-backed notes calls are counted (these are the paid calls in production). */
function countingServices(env: Record<string, string>) {
  const base = createSpeechServices({ MOCK_MODE: 'true', ...env });
  const calls = { generate: 0, live: 0, translate: 0 };
  const services: SpeechServices = {
    ...base,
    notes: {
      get model() { return base.notes.model; },
      generate: (request, options) => { calls.generate++; return base.notes.generate(request, options); },
    },
    liveNotes: {
      get model() { return base.liveNotes.model; },
      update: (request, options) => { calls.live++; return base.liveNotes.update(request, options); },
    },
    notesTranslator: {
      get model() { return base.notesTranslator.model; },
      translateNotes: (request, options) => { calls.translate++; return base.notesTranslator.translateNotes(request, options); },
    },
  };
  return { services, calls };
}

const liveEnv = { LIVE_NOTES_INTERVAL_MS: String(LIVE_INTERVAL_MS), LIVE_NOTES_MIN_NEW_SEGMENTS: '1' };

it('bounds live calls by ceil(duration / interval) + 1 and makes none while nothing new is said', async () => {
  const { services, calls } = countingServices(liveEnv);
  const { app } = await boot({ env: FAST_LIVE_NOTES, services });
  const { client } = await startMeeting(app);
  const startedAt = Date.now();

  client.sendAudio(SENTENCE_FRAMES);
  await client.waitFor('notes.live', () => true, undefined, 15_000);
  expect(calls.live).toBe(1);

  // Silence: the draft covers every final, so further ticks must not call the model.
  await delay(3500);
  expect(calls.live).toBe(1);

  client.sendAudio(SENTENCE_FRAMES);
  await client.waitFor('notes.live', ({ notes }) => notes.coveredSegmentCount === 2, undefined, 15_000);
  expect(calls.live).toBe(2);

  client.send({ type: 'session.end' });
  await client.waitFor('notes.ready');
  await delay(1500);
  const elapsedMs = Date.now() - startedAt;
  expect(calls.live).toBeLessThanOrEqual(Math.ceil(elapsedMs / LIVE_INTERVAL_MS) + 1);
  expect(calls.live).toBe(2);
  expect(calls.generate).toBe(1);
  expect(calls.translate).toBe(0);
}, 40_000);

it('makes no notes call at all for a meeting without speech', async () => {
  const { services, calls } = countingServices(liveEnv);
  const { app } = await boot({ env: FAST_LIVE_NOTES, services });
  const { client } = await startMeeting(app);
  await delay(2500);
  client.send({ type: 'session.end' });
  const ended = await client.waitFor('session.ended');
  expect(ended.notes.variants[0]).toMatchObject({ status: 'failed', error: { code: 'TRANSCRIPT_EMPTY' } });
  await delay(500);
  expect(calls).toEqual({ generate: 0, live: 0, translate: 0 });
}, 15_000);

it('pays for one generation and no translation for a single notes language, and for each language once', async () => {
  const { services, calls } = countingServices({ LIVE_NOTES: 'false' });
  const { app } = await boot({ env: { LIVE_NOTES: 'false' }, services });
  const { client, started } = await startMeeting(app);
  client.sendAudio(SENTENCE_FRAMES);
  await client.waitFor('transcript.final');
  client.send({ type: 'session.end' });
  await client.waitFor('notes.status', ({ notes }) => notes.variants[0]?.status === 'ready');
  expect(calls).toEqual({ generate: 1, live: 0, translate: 0 });

  const base = `/api/sessions/${started.sessionId}/notes`;
  // Asking again for the language that is already ready is free.
  const same = await request(app, `${base}/tr`, 'POST');
  expect(same.status).toBe(200);
  expect(calls).toEqual({ generate: 1, live: 0, translate: 0 });

  // A new language costs exactly one translation, once.
  expect((await request(app, `${base}/en`, 'POST')).status).toBe(202);
  await client.waitFor('notes.ready', ({ notes }) => notes.language === 'en');
  await client.waitFor('notes.status', ({ notes }) => notes.variants.length === 2 && notes.variants.every(({ status }) => status === 'ready'));
  expect(calls).toEqual({ generate: 1, live: 0, translate: 1 });
  expect((await request(app, `${base}/en`, 'POST')).status).toBe(200);
  expect((await request(app, `${base}/tr`, 'POST')).status).toBe(200);
  await delay(300);
  expect(calls).toEqual({ generate: 1, live: 0, translate: 1 });

  // Regenerate = one new generation plus one re-translation, never more.
  expect((await request(app, base, 'POST')).status).toBe(202);
  await client.waitFor('notes.status', ({ notes }) => notes.variants.length === 2 && notes.variants.every(({ status }) => status === 'ready'),
    client.ofType('notes.status').at(-1));
  expect(calls).toEqual({ generate: 2, live: 0, translate: 2 });
}, 25_000);

it('generates once and translates once for a two-language meeting; double POST while pending adds no call', async () => {
  const { services, calls } = countingServices({ LIVE_NOTES: 'false', MOCK_FAULTS: JSON.stringify({ notesDelayMs: 800 }) });
  const { app } = await boot({ env: { LIVE_NOTES: 'false' }, faults: { notesDelayMs: 800 }, services });
  const { client, started } = await startMeeting(app, ['tr', 'en']);
  client.sendAudio(SENTENCE_FRAMES);
  await client.waitFor('transcript.final');
  client.send({ type: 'session.end' });
  await client.waitFor('session.ended');

  // Primary is pending (delayed): repeated requests must reuse the single flight.
  const base = `/api/sessions/${started.sessionId}/notes`;
  expect((await request(app, base, 'POST')).status).toBe(202);
  expect((await request(app, base, 'POST')).status).toBe(202);
  await client.waitFor('notes.status', ({ notes }) => notes.variants.every(({ status }) => status === 'ready'), undefined, 10_000);
  await delay(500);
  expect(calls.generate).toBe(1);
  expect(calls.translate).toBe(1);
}, 25_000);
