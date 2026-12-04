import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createSpeechServices } from '@p01/speech';
import type { ApiErrorResponse, SessionInfoResponse } from '@p01/shared';
import type { RunningApp } from '../src/app';
import { startTestApp } from './helpers/app';
import { makeTmpDir } from './helpers/tmp';
import { TestClient, startMessage } from './helpers/ws-client';

const apps: RunningApp[] = [];
const clients: TestClient[] = [];

async function boot(env: Record<string, string | undefined> = {}) {
  const full = { MOCK_MODE: 'true', ...env };
  const app = await startTestApp(full, createSpeechServices(full));
  apps.push(app);
  return app;
}

async function runMeeting(app: RunningApp, audioMs = 6000) {
  const c = await TestClient.connect(app.url);
  clients.push(c);
  c.send(startMessage());
  const started = await c.waitFor('session.started');
  c.sendAudioMs(audioMs);
  await c.waitFor('translation.final', (m) => m.segmentId === 'seg-000002');
  return { c, id: started.sessionId };
}

afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  for (const a of apps.splice(0)) await a.close();
});

describe('GET /api/sessions/:id', () => {
  it('describes a running session', async () => {
    const app = await boot();
    const { id } = await runMeeting(app);
    const res = await fetch(`${app.url}/api/sessions/${id}`);
    expect(res.status).toBe(200);
    const info = (await res.json()) as SessionInfoResponse;
    expect(info).toMatchObject({
      sessionId: id,
      state: 'active',
      endedAt: null,
      segmentCount: 2,
      notes: { variants: [{ language: 'tr', origin: 'generated', status: 'not_started', error: null }] },
      config: { sourceLanguage: 'tr', targetLanguage: 'en', bidirectional: true },
      downloads: { markdown: `/api/sessions/${id}/transcript?format=md`, text: `/api/sessions/${id}/transcript?format=txt`, notes: `/api/sessions/${id}/notes?format=md` },
    });
    expect(info.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('404 NOT_FOUND for unknown or malformed ids', async () => {
    const app = await boot();
    for (const id of ['11111111-1111-4111-8111-111111111111', 'nope', '..%2F..%2Fetc']) {
      const res = await fetch(`${app.url}/api/sessions/${id}`);
      expect(res.status).toBe(404);
      expect(((await res.json()) as ApiErrorResponse).error.code).toBe('NOT_FOUND');
    }
  });
});

describe('GET /api/sessions/:id/transcript', () => {
  it('serves Markdown during the session (current state) with download headers', async () => {
    const app = await boot();
    const { id } = await runMeeting(app);
    const res = await fetch(`${app.url}/api/sessions/${id}/transcript?format=md`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
    expect(res.headers.get('content-disposition')).toMatch(
      new RegExp(`^attachment; filename="meeting-\\d{4}-\\d{2}-\\d{2}-\\d{4}-${id.slice(0, 8)}\\.md"$`),
    );
    const md = await res.text();
    expect(md).toContain('# Meeting transcript — ');
    expect(md).toContain(`- Session: ${id}`);
    expect(md).toContain('- Languages: Türkçe (tr) ⇄ English (en)');
    expect(md).toContain('Herkese günaydın, bugünkü toplantıya hoş geldiniz.');
    expect(md).toMatch(/> \*\*\(en\)\*\* \[en\] Herkese/);
    expect(md).toMatch(/\*\*\[00:00:03\] \(en\)\*\* Thanks, let's start/);
  });

  it('serves plain text and defaults to Markdown without ?format', async () => {
    const app = await boot();
    const { id } = await runMeeting(app);
    const txt = await fetch(`${app.url}/api/sessions/${id}/transcript?format=txt`);
    expect(txt.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(txt.headers.get('content-disposition')).toMatch(/filename="meeting-.*\.txt"$/);
    expect(await txt.text()).toMatch(/\[00:00:00\] \(tr\) Herkese[^\n]*\n {11}\(en\) \[en\] Herkese/);
    const def = await fetch(`${app.url}/api/sessions/${id}/transcript`);
    expect(def.headers.get('content-type')).toContain('text/markdown');
  });

  it('400 for an unknown format, 404 for an unknown session', async () => {
    const app = await boot();
    const missing = await fetch(`${app.url}/api/sessions/11111111-1111-4111-8111-111111111111/transcript?format=md`);
    expect(missing.status).toBe(404);
    const c = await TestClient.connect(app.url);
    clients.push(c);
    c.send(startMessage());
    const { sessionId } = await c.waitFor('session.started');
    const bad = await fetch(`${app.url}/api/sessions/${sessionId}/transcript?format=pdf`);
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as ApiErrorResponse).error.code).toBe('INVALID_MESSAGE');
  });

  it('is empty-safe for a session without speech', async () => {
    const app = await boot();
    const c = await TestClient.connect(app.url);
    clients.push(c);
    c.send(startMessage());
    const { sessionId } = await c.waitFor('session.started');
    const md = await (await fetch(`${app.url}/api/sessions/${sessionId}/transcript?format=md`)).text();
    expect(md).toContain('_No speech was transcribed._');
  });
});

describe('persistence', () => {
  it('appends segments and translations to segments.jsonl as they happen', async () => {
    const dataDir = makeTmpDir('p01-data-');
    const app = await boot({ DATA_DIR: dataDir, STORAGE_BACKEND: 'files' }); // reads segments.jsonl
    const { id } = await runMeeting(app);
    await app.context.store.flush(id);
    const dir = join(dataDir, 'sessions', id);
    expect(existsSync(join(dir, 'session.json'))).toBe(true);
    const lines = readFileSync(join(dir, 'segments.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(lines.filter((l) => l.kind === 'segment').map((l) => l.id)).toEqual(['seg-000001', 'seg-000002']);
    expect(lines.filter((l) => l.kind === 'translation').map((l) => [l.segmentId, l.status])).toEqual(
      expect.arrayContaining([['seg-000001', 'done'], ['seg-000002', 'done']]),
    );
  });

  it('a failed translation is persisted as failed', async () => {
    const dataDir = makeTmpDir('p01-data-');
    const app = await boot({ DATA_DIR: dataDir, MOCK_FAULTS: '{"translateFailEvery":1}' });
    const c = await TestClient.connect(app.url);
    clients.push(c);
    c.send(startMessage());
    const { sessionId } = await c.waitFor('session.started');
    c.sendAudioMs(3000);
    await c.waitFor('translation.failed');
    await app.context.store.flush(sessionId);
    const view = await app.context.store.load(sessionId);
    expect(view!.segments[0]!.translation).toMatchObject({ status: 'failed', error: { code: 'TRANSLATION_FAILED' } });
  });

  it('after a simulated restart REST rebuilds info and transcript from disk', async () => {
    const dataDir = makeTmpDir('p01-data-');
    const first = await boot({ DATA_DIR: dataDir });
    const { id } = await runMeeting(first);
    await first.context.store.flush(id);
    const before = await (await fetch(`${first.url}/api/sessions/${id}/transcript?format=md`)).text();
    await first.close();

    const second = await boot({ DATA_DIR: dataDir });
    expect(second.context.sessions.get(id)).toBeUndefined();
    const info = (await (await fetch(`${second.url}/api/sessions/${id}`)).json()) as SessionInfoResponse;
    expect(info).toMatchObject({ sessionId: id, state: 'ended', segmentCount: 2 }); // ended by the graceful shutdown
    const after = await (await fetch(`${second.url}/api/sessions/${id}/transcript?format=md`)).text();
    for (const text of ['Herkese günaydın, bugünkü toplantıya hoş geldiniz.', "Thanks, let's start with the status of the release."]) {
      expect(after).toContain(text);
    }
    expect(after).toContain('> **(en)** [en] Herkese');
    expect(after).toContain('> **(tr)** [tr] Thanks');
    expect(before).toContain('Herkese');
    const txt = await fetch(`${second.url}/api/sessions/${id}/transcript?format=txt`);
    expect(txt.status).toBe(200);
  });
});
