import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSpeechServices } from '@p01/speech';
import type { ApiErrorResponse, MeetingSummary, SpeechServices, Summarizer, SummaryResponse } from '@p01/shared';
import type { RunningApp } from '../src/app';
import { startTestApp } from './helpers/app';
import { FakeStt, deferred, err } from './helpers/fakes';
import { sampleView } from './helpers/sample';
import { makeTmpDir } from './helpers/tmp';
import { TestClient, startMessage } from './helpers/ws-client';

const apps: RunningApp[] = [];
const clients: TestClient[] = [];

async function boot(env: Record<string, string | undefined> = {}, patch?: (s: SpeechServices) => SpeechServices) {
  const full = { MOCK_MODE: 'true', ...env };
  const base = createSpeechServices(full);
  const app = await startTestApp(full, patch ? patch(base) : base);
  apps.push(app);
  return app;
}

async function meeting(app: RunningApp, audioMs = 3000) {
  const c = await TestClient.connect(app.url);
  clients.push(c);
  c.send(startMessage());
  const { sessionId } = await c.waitFor('session.started');
  if (audioMs > 0) {
    c.sendAudioMs(audioMs);
    await c.waitFor('translation.final');
  }
  return { c, id: sessionId };
}

const getSummary = (app: RunningApp, id: string, q = '') => fetch(`${app.url}/api/sessions/${id}/summary${q}`);
const postSummary = (app: RunningApp, id: string) => fetch(`${app.url}/api/sessions/${id}/summary`, { method: 'POST' });

afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  for (const a of apps.splice(0)) await a.close();
});

describe('end -> summary over WebSocket (mock services)', () => {
  it('session.end -> session.ended (with downloads) -> summary.ready; files are downloadable', async () => {
    const app = await boot();
    const { c, id } = await meeting(app);
    c.send({ type: 'session.end' });
    const ended = await c.waitFor('session.ended');
    expect(ended).toMatchObject({ sessionId: id, reason: 'user', segmentCount: 1, summaryStatus: 'pending' });
    const ready = await c.waitFor('summary.ready');
    expect(ready.summary).toMatchObject({ sessionId: id, title: 'Mock summary' });
    expect(ready.summary.decisions.length).toBeGreaterThanOrEqual(1);
    expect(ready.summary.actionItems.length).toBeGreaterThanOrEqual(1);
    expect(c.messages.map((m) => m.type).indexOf('summary.ready')).toBeGreaterThan(c.messages.map((m) => m.type).indexOf('session.ended'));

    const md = await (await fetch(`${app.url}${ended.downloads.markdown}`)).text();
    expect(md).toContain('## Summary');
    expect(md).toContain('Mock summary');
    expect(md).toContain('| Owner | Task | Due |');
    const txt = await (await fetch(`${app.url}${ended.downloads.text}`)).text();
    expect(txt).toContain('SUMMARY: Mock summary');
    expect(c.ws.readyState).toBe(c.ws.OPEN); // the socket stays open for retry pushes
  });

  it('keeps the socket usable after the end: pong, audio is silently dropped', async () => {
    const app = await boot();
    const { c } = await meeting(app, 0);
    c.send({ type: 'session.end' });
    await c.waitFor('session.ended');
    c.sendAudio(3200);
    c.send({ type: 'session.end' }); // idempotent
    c.send({ type: 'ping', t: 7 });
    await c.waitFor('pong');
    expect(c.ofType('error')).toEqual([]);
    expect(c.ofType('session.ended')).toHaveLength(1);
  });

  it('empty meeting -> summary.failed TRANSCRIPT_EMPTY, session info says failed summary', async () => {
    const app = await boot();
    const { c, id } = await meeting(app, 0);
    c.send({ type: 'session.end' });
    await c.waitFor('session.ended');
    const failed = await c.waitFor('summary.failed');
    expect(failed.error).toMatchObject({ code: 'TRANSCRIPT_EMPTY', retryable: false });
    const res = await getSummary(app, id);
    expect(res.status).toBe(200);
    expect((await res.json()) as SummaryResponse).toMatchObject({ status: 'failed', error: { code: 'TRANSCRIPT_EMPTY' } });
  });

  it('summarizer fault -> summary.failed, transcript download still works, POST retry is accepted', async () => {
    const app = await boot({ MOCK_FAULTS: '{"summaryError":"SUMMARY_FAILED"}' });
    const { c, id } = await meeting(app);
    c.send({ type: 'session.end' });
    const ended = await c.waitFor('session.ended');
    const failed = await c.waitFor('summary.failed');
    expect(failed.error.code).toBe('SUMMARY_FAILED');
    expect((await fetch(`${app.url}${ended.downloads.markdown}`)).status).toBe(200);

    const retry = await postSummary(app, id);
    expect(retry.status).toBe(202);
    expect(await retry.json()).toEqual({ status: 'pending' });
    await new Promise((r) => setTimeout(r, 100));
    expect(c.ofType('summary.failed')).toHaveLength(2); // fault is permanent in this config
  });
});

describe('GET /api/sessions/:id/summary', () => {
  function slowSummarizer() {
    const gate = deferred<MeetingSummary>();
    const summarizer: Summarizer = { model: 'slow', summarize: () => gate.promise };
    return { gate, patch: (s: SpeechServices): SpeechServices => ({ ...s, summarizer }) };
  }

  it('202 not_started while the meeting runs, 202 pending while generating, 200 ready afterwards', async () => {
    const slow = slowSummarizer();
    const app = await boot({}, slow.patch);
    const { c, id } = await meeting(app);

    const running = await getSummary(app, id);
    expect(running.status).toBe(202);
    expect(await running.json()).toEqual({ status: 'not_started' });

    c.send({ type: 'session.end' });
    await c.waitFor('session.ended');
    const pending = await getSummary(app, id);
    expect(pending.status).toBe(202);
    expect(await pending.json()).toEqual({ status: 'pending' });
    expect((await getSummary(app, id, '?format=md')).status).toBe(404); // not ready yet

    slow.gate.resolve({
      sessionId: id, language: 'en', title: 'Slow one', overview: 'Done.', keyPoints: [],
      decisions: [], actionItems: [], generatedAt: new Date().toISOString(), model: 'slow',
    });
    await c.waitFor('summary.ready');

    const ready = await getSummary(app, id);
    expect(ready.status).toBe(200);
    expect(((await ready.json()) as SummaryResponse)).toMatchObject({ status: 'ready', summary: { title: 'Slow one' } });

    const md = await getSummary(app, id, '?format=md');
    expect(md.status).toBe(200);
    expect(md.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
    expect(md.headers.get('content-disposition')).toMatch(/^attachment; filename="summary-\d{4}-\d{2}-\d{2}-\d{4}-[0-9a-f]{8}\.md"$/);
    expect(await md.text()).toContain('# Slow one');
  });

  it('404 for unknown sessions, 400 for an unknown format', async () => {
    const app = await boot();
    const missing = await getSummary(app, '11111111-1111-4111-8111-111111111111');
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as ApiErrorResponse).error.code).toBe('NOT_FOUND');
    const { id } = await meeting(app, 0);
    expect((await getSummary(app, id, '?format=pdf')).status).toBe(400);
  });
});

describe('POST /api/sessions/:id/summary', () => {
  it('409 INVALID_STATE while the session is still running, 404 for unknown ids', async () => {
    const app = await boot();
    const { id } = await meeting(app, 0);
    const running = await postSummary(app, id);
    expect(running.status).toBe(409);
    expect(((await running.json()) as ApiErrorResponse).error.code).toBe('INVALID_STATE');
    expect((await postSummary(app, '11111111-1111-4111-8111-111111111111')).status).toBe(404);
    expect((await postSummary(app, 'bad id')).status).toBe(404);
  });

  it('retry after a transient failure succeeds, is pushed over WS and becomes GET-able', async () => {
    let calls = 0;
    const app = await boot({}, (s) => ({
      ...s,
      summarizer: {
        model: 'flaky',
        async summarize(req) {
          if (++calls === 1) throw err('SUMMARY_TIMEOUT', true);
          return { sessionId: req.sessionId, language: req.language, title: 'Second try', overview: 'ok', keyPoints: [], decisions: [], actionItems: [], generatedAt: new Date().toISOString(), model: 'flaky' };
        },
      },
    }));
    const { c, id } = await meeting(app);
    c.send({ type: 'session.end' });
    await c.waitFor('summary.failed');

    const res = await postSummary(app, id);
    expect(res.status).toBe(202);
    const ready = await c.waitFor('summary.ready');
    expect(ready.summary.title).toBe('Second try');
    expect(((await (await getSummary(app, id)).json()) as SummaryResponse)).toMatchObject({ status: 'ready' });
    const md = await (await fetch(`${app.url}/api/sessions/${id}/transcript?format=md`)).text();
    expect(md).toContain('Second try');
  });

  it('POST while pending is idempotent (202, no second summarizer call)', async () => {
    const gate = deferred<MeetingSummary>();
    let calls = 0;
    const app = await boot({}, (s) => ({ ...s, summarizer: { model: 'g', summarize: () => (calls++, gate.promise) } }));
    const { c, id } = await meeting(app);
    c.send({ type: 'session.end' });
    await c.waitFor('session.ended');
    await new Promise((r) => setTimeout(r, 30));
    expect((await postSummary(app, id)).status).toBe(202);
    expect(calls).toBe(1);
    gate.reject(err('SUMMARY_FAILED', true));
    await c.waitFor('summary.failed');
  });

  it('can regenerate the summary of a session that only exists on disk (after a restart)', async () => {
    const dataDir = makeTmpDir('p01-data-');
    const first = await boot({ DATA_DIR: dataDir });
    const { c, id } = await meeting(first);
    c.send({ type: 'session.end' });
    await c.waitFor('summary.ready');
    await first.close();

    const second = await boot({ DATA_DIR: dataDir, MOCK_FAULTS: '' });
    expect(second.context.sessions.get(id)).toBeUndefined();
    // already has a summary on disk
    expect(((await (await getSummary(second, id)).json()) as SummaryResponse)).toMatchObject({ status: 'ready' });
    // regenerate it
    expect((await postSummary(second, id)).status).toBe(202);
    await second.context.sessions.get(id)?.settled();
    expect(((await (await getSummary(second, id)).json()) as SummaryResponse)).toMatchObject({ status: 'ready' });
    expect(second.context.sessions.get(id)).toBeDefined(); // restored into memory
    expect((await second.context.store.load(id))?.endReason).toBe('user');
  });
});

describe('server shutdown', () => {
  it('waits for the pending STT reconnect to close after a user ends the meeting', async () => {
    const stt = new FakeStt();
    const app = await boot({}, (services) => ({ ...services, stt }));
    const { c, id } = await meeting(app, 0);
    const reconnecting = deferred<void>();
    const finishReconnect = deferred<void>();
    const open = stt.openStream.bind(stt);
    vi.spyOn(stt, 'openStream').mockImplementationOnce(async (options, handlers) => {
      const stream = await open(options, handlers);
      reconnecting.resolve();
      await finishReconnect.promise;
      return stream;
    });
    stt.current.drop(true);
    let closedAfterAbort: Promise<boolean> | undefined;
    try {
      await reconnecting.promise;
      c.send({ type: 'session.end' });
      expect(await c.waitFor('session.ended')).toMatchObject({ sessionId: id, reason: 'user' });
      await app.context.sessions.get(id)!.settled();
      closedAfterAbort = app.close().then(() => stt.current.aborted);
      c.send({ type: 'ping', t: 42 });
      expect(await c.waitFor('pong')).toMatchObject({ t: 42 });
    } finally {
      finishReconnect.resolve();
      await closedAfterAbort;
    }
    expect(await closedAfterAbort).toBe(true);
    expect((await c.waitClosed()).code).toBe(1001);
  });

  it('rejects new summary requests and an in-flight restore while draining active sessions', async () => {
    const stt = new FakeStt();
    const summarize = vi.fn<Summarizer['summarize']>();
    const app = await boot({}, (services) => ({ ...services, stt, summarizer: { model: 'fake', summarize } }));
    const { c, id } = await meeting(app, 0);
    const stream = stt.current;
    const finishDrain = deferred<void>();
    const end = stream.end.bind(stream);
    vi.spyOn(stream, 'end').mockImplementation(async () => {
      await finishDrain.promise;
      await end();
    });

    const view = sampleView();
    const restoring = deferred<void>();
    const finishRestore = deferred<void>();
    const load = vi.spyOn(app.context.store, 'load').mockImplementationOnce(async () => {
      restoring.resolve();
      await finishRestore.promise;
      return view;
    });
    const admittedRequest = postSummary(app, view.sessionId);
    await restoring.promise;
    const closing = app.close();
    try {
      const newResponse = await postSummary(app, view.sessionId);
      expect(newResponse.status).toBe(409);
      expect(await newResponse.json()).toMatchObject({ error: { code: 'INVALID_STATE', retryable: true } });
      expect(load).toHaveBeenCalledTimes(1);

      finishRestore.resolve();
      const response = await admittedRequest;
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: { code: 'INVALID_STATE', retryable: true } });
      expect(app.context.sessions.get(view.sessionId)).toBeUndefined();
      expect(summarize).not.toHaveBeenCalled();
    } finally {
      finishRestore.resolve();
      finishDrain.resolve();
      await closing;
    }
    expect(await c.waitFor('session.ended')).toMatchObject({ sessionId: id, reason: 'server_shutdown' });
    expect((await c.waitClosed()).code).toBe(1001);
  });

  it('ends running sessions with reason server_shutdown, persists them and closes sockets with 1001', async () => {
    const dataDir = makeTmpDir('p01-data-');
    const app = await boot({ DATA_DIR: dataDir });
    const { c, id } = await meeting(app);
    await app.close();
    const ended = await c.waitFor('session.ended');
    expect(ended).toMatchObject({ reason: 'server_shutdown', summaryStatus: 'not_started' });
    expect((await c.waitClosed()).code).toBe(1001);

    const again = await boot({ DATA_DIR: dataDir });
    const md = await (await fetch(`${again.url}/api/sessions/${id}/transcript?format=md`)).text();
    expect(md).toContain('Herkese günaydın');
  });
});
