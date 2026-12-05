import { afterEach, describe, expect, it } from 'vitest';
import type { RunningApp } from '../src/app';
import { startTestApp } from './helpers/app';
import { createFakeServices } from './helpers/fake-services';
import { FakeStt } from './helpers/fakes';
import { TestClient, startMessage } from './helpers/ws-client';

let app: RunningApp | undefined;
const clients: TestClient[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  await app?.close();
  app = undefined;
});

const clock = { now: Date.parse('2026-11-20T14:10:00.000Z') };

async function boot() {
  const stt = new FakeStt();
  app = await startTestApp({ MOCK_MODE: 'true' }, createFakeServices({ stt }), { bookmarksNow: () => clock.now });
  return stt;
}

/** A meeting with `audioMs` of audio received. */
async function meeting(version: 2 | 3, audioMs = 20_000) {
  const c = await TestClient.connect(app!.url);
  clients.push(c);
  c.send(startMessage({}, version));
  const started = await c.waitFor('session.started');
  c.sendAudioMs(audioMs);
  c.send({ type: 'ping', t: 1 });
  await c.waitFor('pong');
  return { c, started };
}

describe('moment.mark over the WebSocket (ARCHITECTURE §22.4)', () => {
  it('v3: moment.added with the default time (audio received - 5 s) and the note', async () => {
    await boot();
    const { c } = await meeting(3);
    c.send({ type: 'moment.mark', clientId: 'a', note: '  Ask   finance ' });
    const added = await c.waitFor('moment.added');
    expect(added.moment).toMatchObject({ clientId: 'a', atMs: 15_000, note: 'Ask finance', segmentIds: [] });
    expect(c.ofType('error')).toEqual([]);
  });

  it('an explicit atMs is kept; a repeated clientId answers moment.added again with the same bookmark and creates nothing', async () => {
    await boot();
    const { c } = await meeting(3);
    c.send({ type: 'moment.mark', clientId: 'same', atMs: 4000 });
    const first = await c.waitFor('moment.added');
    c.send({ type: 'moment.mark', clientId: 'same', atMs: 9000, note: 'ignored' });
    await c.waitFor('moment.added', (m) => c.ofType('moment.added').indexOf(m) === 1);
    const [one, two] = c.ofType('moment.added').map((m) => m.moment);
    expect(one).toEqual(first.moment);
    expect(two).toEqual(one);
    expect(one!.atMs).toBe(4000);
    expect(c.ofType('error')).toEqual([]);
  });

  it('bad input is a non-fatal INVALID_MESSAGE and the connection keeps working', async () => {
    await boot();
    const { c } = await meeting(3);
    for (const bad of [{ clientId: '' }, { clientId: 'a b' }, { clientId: 'a', atMs: -1 }, { clientId: 'a', atMs: 1.5 }, { clientId: 'a', note: 'x'.repeat(201) }, { clientId: 'a', atMs: 20_001 }]) {
      c.send({ type: 'moment.mark', ...bad });
    }
    await c.waitFor('error', () => c.ofType('error').length === 6);
    expect(c.ofType('error').every((e) => e.error.code === 'INVALID_MESSAGE' && !e.fatal)).toBe(true);
    expect(c.ofType('moment.added')).toEqual([]);
    c.send({ type: 'moment.mark', clientId: 'ok' });
    await c.waitFor('moment.added');
  });

  it('1 new bookmark per second: RATE_LIMITED (retryable); after a second it works', async () => {
    await boot();
    const { c } = await meeting(3);
    c.send({ type: 'moment.mark', clientId: 'a', atMs: 1000 });
    await c.waitFor('moment.added');
    c.send({ type: 'moment.mark', clientId: 'b', atMs: 2000 });
    const limited = await c.waitFor('error');
    expect(limited).toMatchObject({ error: { code: 'RATE_LIMITED', retryable: true }, fatal: false });
    clock.now += 1000;
    c.send({ type: 'moment.mark', clientId: 'b', atMs: 2000 });
    await c.waitFor('moment.added', (m) => m.moment.clientId === 'b');
  });

  it('before session.start the connection has no version yet: the type is unknown (non-fatal)', async () => {
    await boot();
    const c = await TestClient.connect(app!.url);
    clients.push(c);
    c.send({ type: 'moment.mark', clientId: 'a' });
    const e = await c.waitFor('error');
    // The version is only known after session.start: before it the type is as unknown as any v3 type (§22.4).
    expect(e).toMatchObject({ error: { code: 'INVALID_MESSAGE' }, fatal: false });
  });

  it('a final segment that arrives later is linked and moment.added is sent again with the same id', async () => {
    const stt = await boot();
    const { c } = await meeting(3, 40_000);
    c.send({ type: 'moment.mark', clientId: 'a', atMs: 30_000 });
    const first = await c.waitFor('moment.added');
    expect(first.moment.segmentIds).toEqual([]);
    stt.current.final('Hemen sonra.', 'tr', 33_000, 36_000);
    const second = await c.waitFor('moment.added', (m) => m.moment.segmentIds.length > 0);
    expect(second.moment).toEqual({ ...first.moment, segmentIds: ['seg-000001'] });
  });

  it('resume: the snapshot of a v3 client lists the bookmarks', async () => {
    await boot();
    const { c, started } = await meeting(3);
    c.send({ type: 'moment.mark', clientId: 'a', atMs: 5000 });
    const { moment } = await c.waitFor('moment.added');
    c.close();
    const again = await TestClient.connect(app!.url);
    clients.push(again);
    again.send({ type: 'session.resume', protocolVersion: 3, sessionId: started.sessionId, resumeToken: started.resumeToken });
    const snapshot = await again.waitFor('session.snapshot');
    expect(snapshot.bookmarks).toEqual([moment]);
  });
});

describe('moment.mark and protocol v2', () => {
  it('a v2 connection is told the type is unknown (non-fatal) and nothing is created', async () => {
    await boot();
    const { c, started } = await meeting(2);
    c.send({ type: 'moment.mark', clientId: 'a' });
    const e = await c.waitFor('error');
    expect(e).toMatchObject({ error: { code: 'INVALID_MESSAGE', message: 'Unknown message type.' }, fatal: false });
    expect(app!.context.bookmarks.list(started.sessionId)).toEqual([]);
  });

  it('a bookmark made by someone else (REST or another v3 connection) never reaches a v2 connection', async () => {
    await boot();
    const { c, started } = await meeting(2);
    const r = await fetch(`${app!.url}/api/sessions/${started.sessionId}/bookmarks`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId: 'rest', atMs: 1000 }) });
    expect(r.status).toBe(201);
    c.send({ type: 'ping', t: 2 });
    await c.waitFor('pong', (m) => m.t === 2);
    expect(c.rawFrames.join('\n')).not.toContain('moment.added');
    expect(c.rawFrames.join('\n')).not.toContain('bookmark');
  });

  it('resume on v2: the snapshot has no bookmarks key', async () => {
    await boot();
    const { c, started } = await meeting(2);
    app!.context.sessions.get(started.sessionId)!.markBookmark({ clientId: 'a', atMs: 1000, note: null });
    c.close();
    const again = await TestClient.connect(app!.url);
    clients.push(again);
    again.send({ type: 'session.resume', protocolVersion: 2, sessionId: started.sessionId, resumeToken: started.resumeToken });
    const snapshot = await again.waitFor('session.snapshot');
    expect(snapshot).not.toHaveProperty('bookmarks');
    expect(again.rawFrames.join('\n')).not.toContain('bookmark');
  });
});
