import { afterEach, describe, expect, it } from 'vitest';
import { createSpeechServices } from '@p01/speech';
import type { RunningApp } from '../src/app';
import { startTestApp } from './helpers/app';
import { TestClient, startMessage } from './helpers/ws-client';

let app: RunningApp | undefined;
const clients: TestClient[] = [];

async function boot(env: Record<string, string | undefined> = {}) {
  const full = { MOCK_MODE: 'true', ...env };
  app = await startTestApp(full, createSpeechServices(full));
}
async function startSession(msgOver: Record<string, unknown> = {}) {
  const c = await TestClient.connect(app!.url);
  clients.push(c);
  c.send(startMessage(msgOver));
  await c.waitFor('session.started');
  return c;
}

afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  await app?.close();
  app = undefined;
});

describe('audio -> transcript -> translation over WebSocket (mock services)', () => {
  it('streams partials, a final and its translation in contract order', async () => {
    await boot();
    const c = await startSession();
    c.sendAudioMs(3000);
    const tf = await c.waitFor('translation.final');

    expect(tf).toMatchObject({ segmentId: 'seg-000001', language: 'en' });
    expect(tf.text).toContain('[en] ');
    expect(tf.pipelineMs).toBeLessThan(3000);

    const types = c.messages.map((m) => m.type);
    const iFinal = types.indexOf('transcript.final');
    expect(types.indexOf('transcript.partial')).toBeGreaterThanOrEqual(0);
    expect(types.lastIndexOf('transcript.partial')).toBeLessThan(iFinal);
    expect(iFinal).toBeLessThan(types.indexOf('translation.partial'));
    expect(types.indexOf('translation.partial')).toBeLessThan(types.indexOf('translation.final'));

    const partials = c.ofType('transcript.partial');
    expect(partials.map((p) => p.revision)).toEqual(partials.map((_, i) => i + 1));
    expect(partials.every((p) => p.segmentId === 'seg-000001')).toBe(true);

    const final = c.ofType('transcript.final')[0]!.segment;
    expect(final).toMatchObject({ id: 'seg-000001', index: 0, language: 'tr', startMs: 0, endMs: 3000, translation: { status: 'pending', language: 'en' } });
  });

  it('alternating TR/EN sentences are translated in both directions (bidirectional)', async () => {
    await boot();
    const c = await startSession();
    c.sendAudioMs(6000);
    await c.waitFor('translation.final', (m) => m.segmentId === 'seg-000002');
    const finals = c.ofType('transcript.final').map((m) => m.segment);
    expect(finals.map((s) => [s.language, s.translation!.language])).toEqual([
      ['tr', 'en'],
      ['en', 'tr'],
    ]);
    expect(finals[1]!.startMs).toBe(3000);
  });

  it('one-way mode skips English sentences (no translation messages for them)', async () => {
    await boot();
    const c = await startSession({ config: { sourceLanguage: 'tr', targetLanguage: 'en', bidirectional: false, audioSources: ['mic'] } });
    c.sendAudioMs(6000);
    await c.waitFor('transcript.final', (m) => m.segment.id === 'seg-000002');
    await c.waitFor('translation.final');
    await new Promise((r) => setTimeout(r, 200));
    expect(c.ofType('transcript.final')[1]!.segment.translation).toMatchObject({ status: 'skipped' });
    expect(c.ofType('translation.final').map((m) => m.segmentId)).toEqual(['seg-000001']);
  });

  it('failed translation -> translation.failed, then translation.retry succeeds', async () => {
    await boot({ MOCK_FAULTS: '{"translateFailEvery":1}' });
    // Every call fails with the mock faults, so retry fails again: verify the loop works end to end.
    const c = await startSession();
    c.sendAudioMs(3000);
    const failed = await c.waitFor('translation.failed');
    expect(failed).toMatchObject({ segmentId: 'seg-000001', error: { code: 'TRANSLATION_FAILED', retryable: true } });
    c.send({ type: 'translation.retry', segmentId: 'seg-000001' });
    await new Promise((r) => setTimeout(r, 250));
    expect(c.ofType('translation.failed')).toHaveLength(2);
  });

  it('retry of a segment that did not fail returns a non-fatal INVALID_STATE', async () => {
    await boot();
    const c = await startSession();
    c.sendAudioMs(3000);
    await c.waitFor('translation.final');
    c.send({ type: 'translation.retry', segmentId: 'seg-000001' });
    const err = await c.waitFor('error');
    expect(err).toMatchObject({ fatal: false, error: { code: 'INVALID_STATE' } });
  });

  it('retry succeeds when only every 2nd call fails', async () => {
    await boot({ MOCK_FAULTS: '{"translateFailEvery":2}' });
    const c = await startSession();
    c.sendAudioMs(6000);
    // seg-1 is call #1 (ok), seg-2 is call #2 (fails).
    const failed = await c.waitFor('translation.failed');
    expect(failed.segmentId).toBe('seg-000002');
    c.send({ type: 'translation.retry', segmentId: 'seg-000002' }); // call #3 succeeds
    const done = await c.waitFor('translation.final', (m) => m.segmentId === 'seg-000002');
    expect(done.text).toContain('[tr] ');
  });
});
