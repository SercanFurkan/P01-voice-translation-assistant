import { AUDIO_FORMAT, PROTOCOL_VERSION, type ClientMessage, type MetricsResponse } from '@p01/shared';
import { describe, expect, it } from 'vitest';
import { MeetingClient, boot, runMeeting, startMeeting } from './meeting-harness';

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

describe('/healthz and /readyz', () => {
  it('liveness and readiness are 200 with no personal data', async () => {
    const { app } = await boot();
    const live = await fetch(`${app.url}/healthz`);
    expect(live.status).toBe(200);
    expect(await live.json()).toEqual({ status: 'ok' });
    const ready = await fetch(`${app.url}/readyz`);
    expect(ready.status).toBe(200);
    expect(await ready.json()).toEqual({ status: 'ready', checks: { database: 'ok', draining: false } });
  });

  it('readyz is 503 after beginDrain while healthz stays 200', async () => {
    const { app } = await boot();
    app.beginDrain();
    const ready = await fetch(`${app.url}/readyz`);
    expect(ready.status).toBe(503);
    expect(await ready.json()).toMatchObject({ status: 'not_ready', checks: { draining: true } });
    expect((await fetch(`${app.url}/healthz`)).status).toBe(200);
  });

  it('readyz is 503 while close() is ending a running session', async () => {
    const { app } = await boot();
    const { client } = await startMeeting(app);
    client.sendAudio(30);
    await client.waitFor('transcript.final');
    const closing = app.close();
    let status = 0;
    try {
      status = (await fetch(`${app.url}/readyz`, { signal: AbortSignal.timeout(1000) })).status;
    } catch {
      status = -1; // the server was already gone: close() finished first, so the window was too short to observe
    }
    await closing;
    expect(status).toBe(503);
    expect(status, 'readyz answered 200 during close()').not.toBe(200);
  });
});

describe('/api/metrics access', () => {
  it('loopback without proxy headers is allowed, a proxied request is hidden (404)', async () => {
    const { app } = await boot({ env: { TRUST_PROXY: 'loopback' } });
    expect((await fetch(`${app.url}/api/metrics`)).status).toBe(200);
    const proxied = await fetch(`${app.url}/api/metrics`, { headers: { 'X-Forwarded-For': '203.0.113.5' } });
    expect(proxied.status).toBe(404);
    expect((await fetch(`${app.url}/api/metrics`, { headers: { Forwarded: 'for=203.0.113.5' } })).status).toBe(404);
  });

  it('with METRICS_TOKEN only the bearer token opens it, also for proxied requests', async () => {
    const token = 't'.repeat(40);
    const { app } = await boot({ env: { METRICS_TOKEN: token, TRUST_PROXY: 'loopback' } });
    expect((await fetch(`${app.url}/api/metrics`)).status).toBe(404); // loopback no longer enough
    expect((await fetch(`${app.url}/api/metrics`, { headers: { Authorization: 'Bearer wrong' } })).status).toBe(404);
    const ok = await fetch(`${app.url}/api/metrics`, { headers: { Authorization: `Bearer ${token}`, 'X-Forwarded-For': '203.0.113.5' } });
    expect(ok.status).toBe(200);
    expect((await ok.json() as MetricsResponse).schemaVersion).toBe(1);
  });
});

describe('metrics after a mock meeting', () => {
  it('counts sessions, reports pipelineMs percentiles and leaks no id, address or transcript text', async () => {
    const { app } = await boot();
    const { sessionId, texts, client } = await runMeeting(app, { sentences: 3 });
    await client.waitFor('session.ended');
    await fetch(`${app.url}/healthz`);
    const raw = await (await fetch(`${app.url}/api/metrics`)).text();
    const m = JSON.parse(raw) as MetricsResponse;
    expect(m.sessions.startedTotal).toBe(1);
    expect(Object.values(m.sessions.endedTotal).reduce((a, b) => a + b, 0)).toBe(1);
    expect(m.sessions.active).toBe(0);
    expect(m.translation.doneTotal).toBeGreaterThanOrEqual(3);
    expect(m.pipelineMs.samples).toBeGreaterThanOrEqual(3);
    expect(m.pipelineMs.p50).not.toBeNull();
    expect(m.pipelineMs.p95).not.toBeNull();
    expect(m.pipelineMs.p95!).toBeGreaterThanOrEqual(m.pipelineMs.p50!);
    expect(m.process.rssBytes).toBeGreaterThan(0);
    expect(m.http.requestsTotal).toBeGreaterThan(0);

    expect(raw).not.toContain(sessionId);
    expect(raw).not.toMatch(UUID);
    expect(raw).not.toContain('@');
    for (const text of texts) expect(raw).not.toContain(text);
    expect(raw).not.toContain('127.0.0.1');
  });

  it('a refused start shows up as a counter', async () => {
    const { app } = await boot({ env: { SESSION_LIMIT: '1' } });
    const first = await startMeeting(app);
    const second = await MeetingClient.connect(app);
    second.send({ type: 'session.start', protocolVersion: PROTOCOL_VERSION, config: { sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['mic'] }, audio: AUDIO_FORMAT } as ClientMessage);
    await second.waitFor('error');
    expect(first.client.socket.readyState).toBe(1);
    const m = await (await fetch(`${app.url}/api/metrics`)).json() as MetricsResponse;
    expect(m.sessions.refusedTotal.SESSION_LIMIT_REACHED).toBe(1);
    expect(m.errorsTotal.SESSION_LIMIT_REACHED).toBeGreaterThanOrEqual(1);
  });
});
