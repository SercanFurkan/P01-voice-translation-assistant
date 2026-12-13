import { afterEach, describe, expect, it } from 'vitest';
import type { ApiErrorResponse, SegmentsResponse } from '@p01/shared';
import type { RunningApp } from '../src/app';
import { startTestApp } from './helpers/app';
import { signup, type Account } from './helpers/auth';
import { createFakeServices } from './helpers/fake-services';
import { FakeStt } from './helpers/fakes';
import { SAMPLE_ID, sampleView } from './helpers/sample';
import { TestClient, startMessage } from './helpers/ws-client';

const apps: RunningApp[] = [];
const clients: TestClient[] = [];
const UNKNOWN = '00000000-0000-4000-8000-000000000000';

afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  for (const a of apps.splice(0)) await a.close();
});

async function boot(env: Record<string, string | undefined> = {}) {
  const stt = new FakeStt();
  const app = await startTestApp({ MOCK_MODE: 'true', ...env }, createFakeServices({ stt }));
  apps.push(app);
  return { app, stt };
}

/** Starts a v3 session and lets three speakers say one sentence each. `talk=false` leaves it silent. */
async function meeting(app: RunningApp, stt: FakeStt, account?: Account, talk = true) {
  const c = await TestClient.connect(app.url, account ? { headers: { cookie: account.cookie } } : {});
  clients.push(c);
  c.send(startMessage({ config: { sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['mic'], diarization: true } }, 3));
  const started = await c.waitFor('session.started');
  if (talk) {
    stt.current.final('Merhaba, ben Ayşe.', 'tr', 0, 1500, '1');
    stt.current.final('Selam, ben Mehmet.', 'tr', 800, 2300, '2');
    stt.current.final('Ben de Zeynep.', 'tr', 1600, 3100, '3');
    await c.waitFor('translation.final', (m) => m.segmentId === 'seg-000003');
  }
  return { c, id: started.sessionId };
}

const get = (app: RunningApp, id: string, account?: Account | null) =>
  fetch(`${app.url}/api/sessions/${id}/segments`, { headers: account ? { cookie: account.cookie } : {} });

describe.each(['db', 'files'])('GET /api/sessions/:id/segments (STORAGE_BACKEND=%s)', (backend) => {
  it('live: the finals so far in index order with translation and speakerId', async () => {
    const { app, stt } = await boot({ STORAGE_BACKEND: backend });
    const { id } = await meeting(app, stt);
    const res = await get(app, id);
    expect(res.status).toBe(200);
    const { segments } = (await res.json()) as SegmentsResponse;
    expect(segments.map((s) => [s.index, s.id, s.text, s.speakerId])).toEqual([
      [0, 'seg-000001', 'Merhaba, ben Ayşe.', 'spk-1'],
      [1, 'seg-000002', 'Selam, ben Mehmet.', 'spk-2'],
      [2, 'seg-000003', 'Ben de Zeynep.', 'spk-3'],
    ]);
    expect(segments[0]!.translation).toMatchObject({ status: 'done', language: 'en' });
    expect(segments[0]!.translation?.text).toBeTruthy();
  });

  it('ended: the same rows after the meeting', async () => {
    const { app, stt } = await boot({ STORAGE_BACKEND: backend });
    const { c, id } = await meeting(app, stt);
    c.send({ type: 'session.end' });
    await c.waitFor('session.ended');
    const { segments } = (await (await get(app, id)).json()) as SegmentsResponse;
    expect(segments.map((s) => s.id)).toEqual(['seg-000001', 'seg-000002', 'seg-000003']);
  });

  it('an empty meeting answers {segments: []}', async () => {
    const { app, stt } = await boot({ STORAGE_BACKEND: backend });
    const { id } = await meeting(app, stt, undefined, false);
    const res = await get(app, id);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ segments: [] });
  });

  it('a stored session folder is served as stored', async () => {
    const { app } = await boot({ STORAGE_BACKEND: backend });
    const view = sampleView();
    await app.context.store.init(view);
    await app.context.store.writeRecord(view);
    for (const seg of view.segments) await app.context.store.appendSegment(view.sessionId, seg);
    await app.context.store.flush(view.sessionId);
    const res = await get(app, SAMPLE_ID);
    expect(res.status).toBe(200);
    const { segments } = (await res.json()) as SegmentsResponse;
    expect(segments.map((s) => s.index)).toEqual(view.segments.map((s) => s.index));
  });
});

describe('GET /api/sessions/:id/segments access', () => {
  it('404 for unknown and malformed ids with the standard body', async () => {
    const { app } = await boot();
    for (const id of [UNKNOWN, 'not-a-uuid!', 'x']) {
      const res = await get(app, id);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: { code: 'NOT_FOUND', message: 'Session not found.', retryable: false } });
    }
  });

  it('AUTH_REQUIRED=true: 401 anonymous, 404 for another user (same body as unknown), 200 for the owner', async () => {
    const { app, stt } = await boot({ AUTH_REQUIRED: 'true' });
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    const ben = await signup(app.url, 'Ben', 'ben@example.com');
    const { id } = await meeting(app, stt, ana);
    for (const target of [id, UNKNOWN]) {
      const r = await get(app, target, null);
      expect(r.status).toBe(401);
      expect(((await r.json()) as ApiErrorResponse).error.code).toBe('UNAUTHENTICATED');
    }
    const unknown = await get(app, UNKNOWN, ben);
    const foreign = await get(app, id, ben);
    expect(foreign.status).toBe(404);
    expect(await foreign.json()).toEqual(await unknown.json());
    const own = await get(app, id, ana);
    expect(own.status).toBe(200);
    expect(((await own.json()) as SegmentsResponse).segments).toHaveLength(3);
  });
});

describe('route order', () => {
  it('does not shadow /api/sessions/search or /api/sessions/:id', async () => {
    const { app, stt } = await boot();
    const { id } = await meeting(app, stt);
    expect((await fetch(`${app.url}/api/sessions/${id}`)).status).toBe(200);
    const search = await fetch(`${app.url}/api/sessions/search?q=Merhaba`);
    expect(search.status).toBe(200);
    expect(await search.json()).toMatchObject({ items: expect.any(Array), nextCursor: null });
  });
});
