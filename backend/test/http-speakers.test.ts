import { request } from 'node:http';
import { strFromU8, unzipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import type { ApiErrorResponse, Speaker, SpeakersChangedResponse, SpeakersResponse } from '@p01/shared';
import type { RunningApp } from '../src/app';
import type { FileSessionStore } from '../src/storage/session-store';
import { startTestApp } from './helpers/app';
import { signup, type Account } from './helpers/auth';
import { createFakeServices, FakeNotesGenerator, fakeNotes } from './helpers/fake-services';
import { FakeStt } from './helpers/fakes';
import { makeTmpDir } from './helpers/tmp';
import { SAMPLE_ID, sampleView } from './helpers/sample';
import { TestClient, startMessage } from './helpers/ws-client';


const apps: RunningApp[] = [];
const clients: TestClient[] = [];

interface Reply {
  status: number;
  json: unknown;
  text: string;
  headers: Record<string, string | string[] | undefined>;
}

/** Plain http client (fetch would not let tests set Origin or send odd bodies). */
function send(app: RunningApp, method: string, path: string, opts: { headers?: Record<string, string>; body?: string | Buffer } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(`${app.url}${path}`, { method, headers: opts.headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json: unknown = null;
        try {
          json = JSON.parse(text);
        } catch {
          /* not JSON */
        }
        resolve({ status: res.statusCode ?? 0, json, text, headers: res.headers });
      });
    });
    req.on('error', reject);
    req.end(opts.body);
  });
}
const JSON_HEADERS = { 'Content-Type': 'application/json' };
const patch = (app: RunningApp, id: string, speakerId: string, body: unknown, headers: Record<string, string> = JSON_HEADERS) =>
  send(app, 'PATCH', `/api/sessions/${id}/speakers/${speakerId}`, { headers, body: typeof body === 'string' ? body : JSON.stringify(body) });
const merge = (app: RunningApp, id: string, body: unknown, headers: Record<string, string> = JSON_HEADERS) =>
  send(app, 'POST', `/api/sessions/${id}/speakers/merge`, { headers, body: typeof body === 'string' ? body : JSON.stringify(body) });
const list = (app: RunningApp, id: string) => send(app, 'GET', `/api/sessions/${id}/speakers`);
const errorCode = (r: Reply) => (r.json as ApiErrorResponse).error.code;

/** A running app whose STT is a FakeStt, so tests decide which speaker label each final carries. */
async function boot(env: Record<string, string | undefined> = {}) {
  const stt = new FakeStt();
  const app = await startTestApp({ MOCK_MODE: 'true', AUTO_SPEAKER_NAMES: 'false', ...env }, createFakeServices({ stt }));
  apps.push(app);
  return { app, stt };
}

/** Start a session as `version` (as `account` when given); three speakers talk (labels 1, 2, 3). */
async function meeting(app: RunningApp, stt: FakeStt, version: 2 | 3 = 3, diarization = true, account?: Account) {
  const c = await TestClient.connect(app.url, account ? { headers: { cookie: account.cookie } } : {});
  clients.push(c);
  c.send(startMessage({ config: { sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['mic'], ...(version === 3 ? { diarization } : {}) } }, version));
  const started = await c.waitFor('session.started');
  stt.current.final('Merhaba, ben Ayşe.', 'tr', 0, 1500, '1');
  stt.current.final('Selam, ben Mehmet.', 'tr', 800, 2300, '2');
  stt.current.final('Ben de Zeynep.', 'tr', 1600, 3100, '3');
  await c.waitFor('translation.final', (m) => m.segmentId === 'seg-000003');
  return { c, id: started.sessionId };
}

afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  for (const a of apps.splice(0)) await a.close();
});

describe('GET /api/sessions/:id/speakers', () => {
  it('lists every speaker of a live session in ordinal order', async () => {
    const { app, stt } = await boot();
    const { id } = await meeting(app, stt);
    const res = await list(app, id);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const body = res.json as SpeakersResponse;
    expect(body.speakers.map((s) => [s.id, s.ordinal, s.label, s.displayName, s.origin, s.mergedInto])).toEqual([
      ['spk-1', 1, 'Speaker 1', null, 'diarization', null],
      ['spk-2', 2, 'Speaker 2', null, 'diarization', null],
      ['spk-3', 3, 'Speaker 3', null, 'diarization', null],
    ]);
  });

  it('includes merged speakers, for ended sessions too', async () => {
    const { app, stt } = await boot();
    const { c, id } = await meeting(app, stt);
    expect((await merge(app, id, { from: ['spk-3'], into: 'spk-1' })).status).toBe(200);
    c.send({ type: 'session.end' });
    await c.waitFor('session.ended');
    const body = (await list(app, id)).json as SpeakersResponse;
    expect(body.speakers.map((s) => [s.id, s.mergedInto])).toEqual([['spk-1', null], ['spk-2', null], ['spk-3', 'spk-1']]);
  });

  it('a session without speakers (diarization off) answers an empty list', async () => {
    const { app, stt } = await boot();
    const { id } = await meeting(app, stt, 3, false);
    expect(((await list(app, id)).json as SpeakersResponse).speakers).toEqual([]);
  });

  it('a legacy session folder (no speakers.json) answers [] and has no speaker to patch', async () => {
    const { app } = await boot();
    const view = sampleView();
    await app.context.store.init(view);
    await app.context.store.writeRecord(view);
    for (const seg of view.segments) await app.context.store.appendSegment(view.sessionId, seg);
    await app.context.store.flush(view.sessionId);
    const res = await list(app, SAMPLE_ID);
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ speakers: [] });
    expect((await patch(app, SAMPLE_ID, 'spk-1', { displayName: 'X' })).status).toBe(404);
  });

  it('404 for unknown sessions and malformed ids, with the standard error body', async () => {
    const { app } = await boot();
    for (const id of ['00000000-0000-4000-8000-000000000000', 'not-a-uuid!', 'x']) {
      const res = await list(app, id);
      expect(res.status).toBe(404);
      expect(res.json).toEqual({ error: { code: 'NOT_FOUND', message: 'Session not found.', retryable: false } });
    }
  });

  it('is restored from disk after a restart', async () => {
    const dataDir = makeTmpDir('p01-restart-');
    const first = await boot({ DATA_DIR: dataDir });
    const { c, id } = await meeting(first.app, first.stt);
    await patch(first.app, id, 'spk-1', { displayName: 'Ayşe' });
    c.send({ type: 'session.end' });
    await c.waitFor('session.ended');
    await first.app.context.sessions.get(id)!.settled();
    await first.app.close();
    apps.splice(apps.indexOf(first.app), 1);

    const second = await boot({ DATA_DIR: dataDir });
    const body = (await list(second.app, id)).json as SpeakersResponse;
    expect(body.speakers[0]).toMatchObject({ id: 'spk-1', displayName: 'Ayşe', origin: 'manual' });
    // and it can still be changed: rename, then the downloads show it
    const res = await patch(second.app, id, 'spk-2', { displayName: 'Mehmet' });
    expect(res.status).toBe(200);
    const md = await send(second.app, 'GET', `/api/sessions/${id}/transcript?format=md`);
    expect(md.text).toContain('**[00:00:00] Ayşe (tr)** Merhaba, ben Ayşe.');
    expect(md.text).toContain('**[00:00:00] Mehmet (tr)** Selam, ben Mehmet.');
    expect(md.text).toContain('- Speakers: Ayşe, Mehmet, Speaker 3');
  });
});

describe('PATCH /api/sessions/:id/speakers/:speakerId', () => {
  it('sets a normalized name: 200 with the full list and notesStale false; origin manual', async () => {
    const { app, stt } = await boot();
    const { id } = await meeting(app, stt);
    const res = await patch(app, id, 'spk-2', { displayName: '  Mehmet   Demir ' });
    expect(res.status).toBe(200);
    const body = res.json as SpeakersChangedResponse;
    expect(body.notesStale).toBe(false);
    expect(body.speakers[1]).toMatchObject({ id: 'spk-2', displayName: 'Mehmet Demir', origin: 'manual', label: 'Speaker 2' });
    expect(((await list(app, id)).json as SpeakersResponse).speakers).toEqual(body.speakers);
  });

  it('null resets to the automatic name', async () => {
    const { app, stt } = await boot();
    const { id } = await meeting(app, stt);
    await patch(app, id, 'spk-1', { displayName: 'Ayşe' });
    const res = await patch(app, id, 'spk-1', { displayName: null });
    expect(res.status).toBe(200);
    expect((res.json as SpeakersChangedResponse).speakers[0]).toMatchObject({ displayName: null, origin: 'diarization' });
  });

  it('the same value again is 200 without a push', async () => {
    const { app, stt } = await boot();
    const { c, id } = await meeting(app, stt);
    await patch(app, id, 'spk-1', { displayName: 'Ayşe' });
    const before = c.ofType('speakers.update').length;
    expect((await patch(app, id, 'spk-1', { displayName: 'Ayşe' })).status).toBe(200);
    c.send({ type: 'ping', t: 1 });
    await c.waitFor('pong');
    expect(c.ofType('speakers.update')).toHaveLength(before);
  });

  it.each([
    ['not an object (array)', '[]'],
    ['not an object (null)', 'null'],
    ['not an object (string)', '"x"'],
    ['not JSON', '{nope'],
    ['empty body', ''],
    ['displayName missing', '{}'],
    ['displayName a number', '{"displayName":5}'],
    ['displayName a boolean', '{"displayName":false}'],
    ['unknown key', '{"displayName":"A","extra":1}'],
    ['empty name', '{"displayName":"   "}'],
    ['name too long', JSON.stringify({ displayName: 'x'.repeat(61) })],
    ['control character', '{"displayName":"A\\u0000B"}'],
    ['bidi control', '{"displayName":"A\\u202eB"}'],
  ])('400 INVALID_MESSAGE: %s', async (_name, body) => {
    const { app, stt } = await boot();
    const { id } = await meeting(app, stt);
    const res = await patch(app, id, 'spk-1', body);
    expect(res.status).toBe(400);
    expect(errorCode(res)).toBe('INVALID_MESSAGE');
    expect(((await list(app, id)).json as SpeakersResponse).speakers[0]!.displayName).toBeNull();
  });

  it('403 for a foreign Origin (and nothing changes); an allowed Origin and no Origin both work', async () => {
    const { app, stt } = await boot();
    const { id } = await meeting(app, stt);
    for (const origin of ['http://evil.example', 'null', 'http://localhost:5173.evil.example']) {
      const res = await patch(app, id, 'spk-1', { displayName: 'Hacked' }, { ...JSON_HEADERS, Origin: origin });
      expect(res.status).toBe(403);
      expect(errorCode(res)).toBe('INVALID_MESSAGE');
    }
    expect(((await list(app, id)).json as SpeakersResponse).speakers[0]!.displayName).toBeNull();
    expect((await patch(app, id, 'spk-1', { displayName: 'A' }, { ...JSON_HEADERS, Origin: 'http://localhost:5173/' })).status).toBe(200);
    expect((await patch(app, id, 'spk-1', { displayName: 'B' }, { ...JSON_HEADERS, Origin: app.url })).status).toBe(200);
    expect((await patch(app, id, 'spk-1', { displayName: 'C' })).status).toBe(200);
  });

  it('404 for an unknown session, unknown speaker and malformed speaker ids', async () => {
    const { app, stt } = await boot();
    const { id } = await meeting(app, stt);
    expect((await patch(app, '00000000-0000-4000-8000-000000000000', 'spk-1', { displayName: 'A' })).status).toBe(404);
    for (const speakerId of ['spk-9', 'spk-0', 'spk-01', 'spk-1234567', 'speaker-1', 'SPK-1', 'merge']) {
      const res = await patch(app, id, speakerId, { displayName: 'A' });
      expect(res.status, speakerId).toBe(404);
      expect(errorCode(res)).toBe('NOT_FOUND');
    }
  });

  it('409 INVALID_STATE for a merged speaker (rename its target)', async () => {
    const { app, stt } = await boot();
    const { id } = await meeting(app, stt);
    await merge(app, id, { from: ['spk-2'], into: 'spk-1' });
    const res = await patch(app, id, 'spk-2', { displayName: 'A' });
    expect(res.status).toBe(409);
    expect(errorCode(res)).toBe('INVALID_STATE');
  });

  it('409 retryable while the server is shutting down', async () => {
    const { app, stt } = await boot();
    const { id } = await meeting(app, stt);
    const shutdown = app.context.sessions.shutdown();
    const res = await patch(app, id, 'spk-1', { displayName: 'A' });
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({ error: { code: 'INVALID_STATE', retryable: true } });
    await shutdown;
  });

  it('413 for a body over 4 KB (declared and streamed), 415 for another content type', async () => {
    const { app, stt } = await boot();
    const { id } = await meeting(app, stt);
    const big = JSON.stringify({ displayName: 'x', pad: 'y'.repeat(5000) });
    const declared = await patch(app, id, 'spk-1', big);
    expect(declared.status).toBe(413);
    expect(errorCode(declared)).toBe('INVALID_MESSAGE');
    const chunked = await new Promise<number>((resolve, reject) => {
      const req = request(`${app.url}/api/sessions/${id}/speakers/spk-1`, { method: 'PATCH', headers: { ...JSON_HEADERS, 'Transfer-Encoding': 'chunked' } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on('error', (e) => (e as NodeJS.ErrnoException).code === 'ECONNRESET' ? undefined : reject(e));
      req.write('{"displayName":"');
      req.write('z'.repeat(3000));
      req.write('z'.repeat(3000));
      req.end('"}');
    });
    expect(chunked).toBe(413);
    for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x']) {
      const res = await patch(app, id, 'spk-1', '{"displayName":"A"}', { 'Content-Type': type });
      expect(res.status, type).toBe(415);
      expect(errorCode(res)).toBe('INVALID_MESSAGE');
    }
    expect((await patch(app, id, 'spk-1', '{"displayName":"A"}', {})).status).toBe(415);
    expect((await patch(app, id, 'spk-1', '{"displayName":"A"}', { 'Content-Type': 'Application/JSON; charset=utf-8' })).status).toBe(200);
    expect(((await list(app, id)).json as SpeakersResponse).speakers[0]!.displayName).toBe('A');
  });

  it('the server still serves requests after an oversized body', async () => {
    const { app, stt } = await boot();
    const { id } = await meeting(app, stt);
    // A client that keeps sending may see its connection reset once the 413 went out; that is the intended behaviour.
    await patch(app, id, 'spk-1', JSON.stringify({ displayName: 'x', pad: 'y'.repeat(100_000) })).catch(() => undefined);
    expect((await list(app, id)).status).toBe(200);
    expect(((await patch(app, id, 'spk-1', { displayName: 'Still works' })).json as SpeakersChangedResponse).speakers[0]!.displayName).toBe('Still works');
  });

  it('405 for other methods on the routes, with Allow', async () => {
    const { app, stt } = await boot();
    const { id } = await meeting(app, stt);
    const get = await send(app, 'GET', `/api/sessions/${id}/speakers/spk-1`);
    expect(get.status).toBe(405);
    expect(get.headers.allow).toBe('PATCH');
    expect((await send(app, 'PUT', `/api/sessions/${id}/speakers`)).status).toBe(405);
    expect((await send(app, 'OPTIONS', `/api/sessions/${id}/speakers/spk-1`)).status).toBe(405); // no CORS preflight answer
  });
});

describe('POST /api/sessions/:id/speakers/merge', () => {
  it('merges: 200 with the list, merged speakers keep their entry, root adopts the first name', async () => {
    const { app, stt } = await boot();
    const { id } = await meeting(app, stt);
    await patch(app, id, 'spk-3', { displayName: 'Zeynep' });
    const res = await merge(app, id, { from: ['spk-3', 'spk-2'], into: 'spk-1' });
    expect(res.status).toBe(200);
    const body = res.json as SpeakersChangedResponse;
    expect(body.notesStale).toBe(false);
    expect(body.speakers.map((s) => [s.id, s.mergedInto])).toEqual([['spk-1', null], ['spk-2', 'spk-1'], ['spk-3', 'spk-1']]);
    expect(body.speakers[0]).toMatchObject({ displayName: 'Zeynep', origin: 'manual' });
  });

  it('is idempotent: the same request again is 200 and changes nothing', async () => {
    const { app, stt } = await boot();
    const { c, id } = await meeting(app, stt);
    const first = (await merge(app, id, { from: ['spk-2'], into: 'spk-1' })).json as SpeakersChangedResponse;
    const pushes = c.ofType('speakers.update').length;
    const again = await merge(app, id, { from: ['spk-2'], into: 'spk-1' });
    expect(again.status).toBe(200);
    expect((again.json as SpeakersChangedResponse).speakers).toEqual(first.speakers);
    c.send({ type: 'ping', t: 1 });
    await c.waitFor('pong');
    expect(c.ofType('speakers.update')).toHaveLength(pushes);
  });

  it('chains stay flat over several requests', async () => {
    const { app, stt } = await boot();
    const { id } = await meeting(app, stt);
    await merge(app, id, { from: ['spk-1'], into: 'spk-2' });
    const res = await merge(app, id, { from: ['spk-2'], into: 'spk-3' });
    expect((res.json as SpeakersChangedResponse).speakers.map((s) => s.mergedInto)).toEqual(['spk-3', 'spk-3', null]);
  });

  it.each([
    ['not an object', '[]'],
    ['not JSON', 'x'],
    ['from missing', '{"into":"spk-1"}'],
    ['into missing', '{"from":["spk-2"]}'],
    ['from not an array', '{"from":"spk-2","into":"spk-1"}'],
    ['from with a non-string', '{"from":[2],"into":"spk-1"}'],
    ['into not a string', '{"from":["spk-2"],"into":1}'],
    ['unknown key', '{"from":["spk-2"],"into":"spk-1","force":true}'],
    ['from empty', '{"from":[],"into":"spk-1"}'],
    ['from over 50', JSON.stringify({ from: Array.from({ length: 51 }, (_, i) => `spk-${i + 2}`), into: 'spk-1' })],
    ['malformed from id', '{"from":["nope"],"into":"spk-1"}'],
    ['malformed into id', '{"from":["spk-2"],"into":"spk-01"}'],
    ['self merge', '{"from":["spk-1"],"into":"spk-1"}'],
    ['self merge among others', '{"from":["spk-2","spk-1"],"into":"spk-1"}'],
  ])('400 INVALID_MESSAGE: %s', async (_name, body) => {
    const { app, stt } = await boot();
    const { id } = await meeting(app, stt);
    const res = await merge(app, id, body);
    expect(res.status).toBe(400);
    expect(errorCode(res)).toBe('INVALID_MESSAGE');
    expect(((await list(app, id)).json as SpeakersResponse).speakers.every((s: Speaker) => s.mergedInto === null)).toBe(true);
  });

  it('400 for a cycle: the root of "into" is among "from"', async () => {
    const { app, stt } = await boot();
    const { id } = await meeting(app, stt);
    await merge(app, id, { from: ['spk-2'], into: 'spk-1' });
    const res = await merge(app, id, { from: ['spk-1'], into: 'spk-2' });
    expect(res.status).toBe(400);
    expect(errorCode(res)).toBe('INVALID_MESSAGE');
  });

  it('404 for an unknown session or any unknown speaker id', async () => {
    const { app, stt } = await boot();
    const { id } = await meeting(app, stt);
    expect((await merge(app, '00000000-0000-4000-8000-000000000000', { from: ['spk-2'], into: 'spk-1' })).status).toBe(404);
    expect((await merge(app, id, { from: ['spk-9'], into: 'spk-1' })).status).toBe(404);
    expect((await merge(app, id, { from: ['spk-2'], into: 'spk-9' })).status).toBe(404);
    expect((await merge(app, id, { from: ['spk-2', 'spk-8'], into: 'spk-1' })).status).toBe(404);
    expect(((await list(app, id)).json as SpeakersResponse).speakers.every((s: Speaker) => s.mergedInto === null)).toBe(true);
  });

  it('409 when a source is already merged into a different root (merges are permanent), and the whole request is rejected', async () => {
    const { app, stt } = await boot();
    const { id } = await meeting(app, stt);
    await merge(app, id, { from: ['spk-2'], into: 'spk-1' }); // spk-2 -> spk-1
    const self = await merge(app, id, { from: ['spk-2', 'spk-3'], into: 'spk-3' });
    expect(self.status).toBe(400); // self merge is checked first
    // spk-2 belongs to spk-1; spk-3 is a separate root. Pointing spk-2 at spk-3 is a conflict.
    const conflict = await merge(app, id, { from: ['spk-2'], into: 'spk-3' });
    expect(conflict.status).toBe(409);
    expect(errorCode(conflict)).toBe('INVALID_STATE');
    // validate first, apply atomically: the valid part of a rejected request does not happen either
    const mixed = await merge(app, id, { from: ['spk-1', 'spk-2'], into: 'spk-3' });
    expect(mixed.status).toBe(409);
    expect(((await list(app, id)).json as SpeakersResponse).speakers.map((s) => s.mergedInto)).toEqual([null, 'spk-1', null]);
    // repeating the original merge is a no-op, not a conflict
    expect((await merge(app, id, { from: ['spk-2'], into: 'spk-1' })).status).toBe(200);
  });

  it('403, 413, 415 and shutdown 409 like the rename route', async () => {
    const { app, stt } = await boot();
    const { id } = await meeting(app, stt);
    const body = { from: ['spk-2'], into: 'spk-1' };
    expect((await merge(app, id, body, { ...JSON_HEADERS, Origin: 'http://evil.example' })).status).toBe(403);
    expect((await merge(app, id, body, { 'Content-Type': 'text/plain' })).status).toBe(415);
    expect((await merge(app, id, JSON.stringify({ ...body, pad: 'x'.repeat(5000) }))).status).toBe(413);
    expect(((await list(app, id)).json as SpeakersResponse).speakers.every((s) => s.mergedInto === null)).toBe(true);
    const shutdown = app.context.sessions.shutdown();
    expect((await merge(app, id, body)).status).toBe(409);
    await shutdown;
  });
});

describe('side effects reach the sockets, the files and the notes state', () => {
  it('a v3 socket gets speakers.update after the change; a v2 socket of its own session gets nothing', async () => {
    const { app, stt } = await boot();
    const v3 = await meeting(app, stt);
    await patch(app, v3.id, 'spk-1', { displayName: 'Ayşe' });
    await v3.c.waitFor('speakers.update', (m) => m.speakers[0]?.displayName === 'Ayşe');
    await merge(app, v3.id, { from: ['spk-3'], into: 'spk-1' });
    const last = await v3.c.waitFor('speakers.update', (m) => m.speakers[2]?.mergedInto === 'spk-1');
    expect(last.sessionId).toBe(v3.id);

    const second = await boot();
    const v2 = await meeting(second.app, second.stt, 2);
    await patch(second.app, v2.id, 'spk-1', { displayName: 'Ayşe' });
    await merge(second.app, v2.id, { from: ['spk-2'], into: 'spk-1' });
    v2.c.send({ type: 'ping', t: 1 });
    await v2.c.waitFor('pong');
    expect(v2.c.ofType('speakers.update' as never)).toHaveLength(0);
    expect(v2.c.rawFrames.join('')).not.toMatch(/speaker/i);
  });

  it('a v2 session still collects speakers (server default) and its downloads carry the names', async () => {
    const { app, stt } = await boot({ DIARIZATION: 'true' });
    const { c, id } = await meeting(app, stt, 2);
    await patch(app, id, 'spk-1', { displayName: 'Ayşe' });
    c.send({ type: 'session.end' });
    await c.waitFor('session.ended');
    const md = await send(app, 'GET', `/api/sessions/${id}/transcript?format=md`);
    expect(md.text).toContain('**[00:00:00] Ayşe (tr)** Merhaba, ben Ayşe.');
    expect(c.rawFrames.join('')).not.toMatch(/speaker/i);
  });

  it('the server-side exports (ZIP, DOCX) carry the current names, and a rename invalidates their cache', async () => {
    const { app, stt } = await boot();
    const { c, id } = await meeting(app, stt);
    c.send({ type: 'session.end' });
    await c.waitFor('session.ended');
    await app.context.sessions.get(id)!.settled();
    const zip = async () => {
      const r = await fetch(`${app.url}/api/sessions/${id}/export?format=zip&include=transcript`);
      expect(r.status).toBe(200);
      const files = unzipSync(new Uint8Array(await r.arrayBuffer()));
      return JSON.parse(strFromU8(files['metadata.json']!)) as { speakers: string[] };
    };
    expect((await zip()).speakers).toEqual(['Speaker 1', 'Speaker 2', 'Speaker 3']);
    const docx = await fetch(`${app.url}/api/sessions/${id}/export?format=docx&include=transcript`);
    expect(docx.status).toBe(200);
    expect((await patch(app, id, 'spk-2', { displayName: 'Mehmet' })).status).toBe(200);
    expect((await merge(app, id, { from: ['spk-3'], into: 'spk-1' })).status).toBe(200);
    expect((await zip()).speakers).toEqual(['Speaker 1', 'Mehmet']);
  });

  it('action-item owners in DOCX and the ZIP notes file follow a rename (cache invalidated)', async () => {
    const stt = new FakeStt();
    const notes = new FakeNotesGenerator();
    notes.impl = async (req) =>
      fakeNotes({
        sessionId: req.sessionId,
        language: req.language,
        actionItems: [{ owner: 'GeneratedOwnerText', task: 'Send the deck', due: null, sourceSegmentIds: [], ownerSpeakerId: 'spk-2' }],
      });
    const app = await startTestApp({ MOCK_MODE: 'true', AUTO_SPEAKER_NAMES: 'false' }, createFakeServices({ stt, notes }));
    apps.push(app);
    const { c, id } = await meeting(app, stt);
    c.send({ type: 'session.end' });
    await c.waitFor('session.ended');
    await c.waitFor('notes.ready');
    await app.context.sessions.get(id)!.settled();
    const docxText = async () => {
      const r = await fetch(`${app.url}/api/sessions/${id}/export?format=docx&include=notes`);
      expect(r.status).toBe(200);
      return strFromU8(unzipSync(new Uint8Array(await r.arrayBuffer()))['word/document.xml']!);
    };
    const zipNotes = async () => {
      const r = await fetch(`${app.url}/api/sessions/${id}/export?format=zip&include=notes`);
      expect(r.status).toBe(200);
      const files = unzipSync(new Uint8Array(await r.arrayBuffer()));
      return Object.entries(files).filter(([n]) => n.includes('notes')).map(([, b]) => strFromU8(b)).join(' ');
    };
    expect(await docxText()).toContain('Speaker 2');
    expect(await zipNotes()).toContain('Speaker 2');
    expect((await patch(app, id, 'spk-2', { displayName: 'Mehmet' })).status).toBe(200);
    const after = await docxText();
    expect(after).toContain('Mehmet');
    expect(after).not.toContain('GeneratedOwnerText');
    expect(await zipNotes()).toContain('Mehmet');
  });

  it('after the meeting the transcripts and notes.md follow every change (written before the answer)', async () => {
    const { app, stt } = await boot({ STORAGE_BACKEND: 'files' }); // reads the session folder (sessionDir)
    const { c, id } = await meeting(app, stt);
    c.send({ type: 'session.end' });
    await c.waitFor('session.ended');
    await c.waitFor('notes.ready');
    await app.context.sessions.get(id)!.settled();

    const before = await send(app, 'GET', `/api/sessions/${id}/transcript?format=txt`);
    expect(before.text).toContain('Speakers: Speaker 1, Speaker 2, Speaker 3');
    const res = await patch(app, id, 'spk-2', { displayName: 'Mehmet' });
    expect(res.status).toBe(200);
    expect((res.json as SpeakersChangedResponse).notesStale).toBe(true);
    // the files on disk, not only the live render
    const dir = (app.context.store as FileSessionStore).sessionDir(id);
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    expect(readFileSync(join(dir, 'transcript.md'), 'utf8')).toContain('Mehmet (tr)');
    expect(readFileSync(join(dir, 'transcript.txt'), 'utf8')).toContain('Speakers: Speaker 1, Mehmet, Speaker 3');
    expect(readFileSync(join(dir, 'speakers.json'), 'utf8')).toContain('Mehmet');
    expect((await merge(app, id, { from: ['spk-3'], into: 'spk-2' })).json).toMatchObject({ notesStale: true });
    expect(readFileSync(join(dir, 'transcript.txt'), 'utf8')).toContain('Speakers: Speaker 1, Mehmet\n');
  });

  it('notesStale is false while the notes are not ready', async () => {
    const { app, stt } = await boot();
    const { id } = await meeting(app, stt);
    expect(((await patch(app, id, 'spk-1', { displayName: 'A' })).json as SpeakersChangedResponse).notesStale).toBe(false);
  });
});

describe('ownership (ARCHITECTURE §14.4) on the speaker routes', () => {
  const UNKNOWN = '00000000-0000-4000-8000-000000000000';
  const as = (account: Account | null, extra: Record<string, string> = JSON_HEADERS) => (account ? { ...extra, cookie: account.cookie } : extra);
  /** The three speaker routes, as `account` (null = anonymous). */
  const routes = async (app: RunningApp, id: string, account: Account | null, origin?: string) => {
    const headers = as(account, origin ? { ...JSON_HEADERS, Origin: origin } : JSON_HEADERS);
    // In order (rename, then merge), so the owner's replies are deterministic.
    const listed = await send(app, 'GET', `/api/sessions/${id}/speakers`, { headers: as(account, {}) });
    const renamed = await patch(app, id, 'spk-1', { displayName: 'Intruder' }, headers);
    const merged = await merge(app, id, { from: ['spk-2'], into: 'spk-1' }, headers);
    return [listed, renamed, merged];
  };
  const untouched = async (app: RunningApp, id: string, owner: Account) => {
    const r = await send(app, 'GET', `/api/sessions/${id}/speakers`, { headers: as(owner, {}) });
    expect((r.json as SpeakersResponse).speakers.every((s) => s.displayName === null && s.mergedInto === null)).toBe(true);
  };

  it('AUTH_REQUIRED=true: 401 for anonymous callers (also for unknown and malformed ids), 404 for another user, 200 for the owner', async () => {
    const { app, stt } = await boot({ AUTH_REQUIRED: 'true' });
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    const ben = await signup(app.url, 'Ben', 'ben@example.com');
    const { id } = await meeting(app, stt, 3, true, ana);

    for (const target of [id, UNKNOWN, 'x']) {
      for (const r of await routes(app, target, null)) {
        expect(r.status, target).toBe(401);
        expect(errorCode(r)).toBe('UNAUTHENTICATED');
      }
    }

    const unknown = await routes(app, UNKNOWN, ben);
    const foreign = await routes(app, id, ben);
    foreign.forEach((r, i) => {
      expect(r.status).toBe(404);
      // Same body as an id that does not exist: the session's existence is not revealed.
      expect(r.json).toEqual(unknown[i]!.json);
    });
    await untouched(app, id, ana);

    const [own, renamed, merged] = await routes(app, id, ana);
    expect(own!.status).toBe(200);
    expect(renamed!.status).toBe(200);
    expect(merged!.status).toBe(200);
    expect(((merged!.json as SpeakersChangedResponse).speakers.find((s) => s.id === 'spk-1'))?.displayName).toBe('Intruder');
  });

  it('the owner keeps the Origin check: a foreign Origin is 403 even for her own session', async () => {
    const { app, stt } = await boot({ AUTH_REQUIRED: 'true' });
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    const { id } = await meeting(app, stt, 3, true, ana);
    const [, renamed, merged] = await routes(app, id, ana, 'https://evil.example');
    expect(renamed!.status).toBe(403);
    expect(merged!.status).toBe(403);
    await untouched(app, id, ana);
  });

  it('a stored session (after a restart) is checked against the owner in session.json', async () => {
    const dataDir = makeTmpDir('p01-owner-restart-');
    // Folder storage: reads session.json (sessionDir); the db backend is covered by session-ownership.test.ts.
    const first = await boot({ AUTH_REQUIRED: 'true', DATA_DIR: dataDir, STORAGE_BACKEND: 'files' });
    const ana = await signup(first.app.url, 'Ana', 'ana@example.com');
    const { c, id } = await meeting(first.app, first.stt, 3, true, ana);
    c.send({ type: 'session.end' });
    await c.waitFor('session.ended');
    await first.app.context.sessions.get(id)!.settled();
    await first.app.close();
    apps.splice(apps.indexOf(first.app), 1);

    const { app } = await boot({ AUTH_REQUIRED: 'true', DATA_DIR: dataDir, STORAGE_BACKEND: 'files' });
    expect(app.context.sessions.get(id)).toBeUndefined();
    const login = await fetch(`${app.url}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'ana@example.com', password: 'password-123' }),
    });
    const anaAgain: Account = { user: ana.user, cookie: (login.headers.get('set-cookie') ?? '').split(';')[0]! };
    const ben = await signup(app.url, 'Ben', 'ben@example.com');

    for (const r of await routes(app, id, null)) expect(r.status).toBe(401);
    for (const r of await routes(app, id, ben)) expect(r.status).toBe(404);
    await untouched(app, id, anaAgain);
    for (const r of await routes(app, id, anaAgain)) expect(r.status).toBe(200);
    // Writing the renamed session back keeps its owner.
    await app.context.sessions.get(id)?.settled();
    await app.context.store.flush(id);
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    expect(JSON.parse(readFileSync(join((app.context.store as FileSessionStore).sessionDir(id), 'session.json'), 'utf8')).ownerId).toBe(ana.user.id);
    for (const r of await routes(app, id, ben)) expect(r.status).toBe(404);
  });

  it('AUTH_REQUIRED=false: an owned session is 404 for anonymous callers and other users; anonymous sessions stay open', async () => {
    const { app, stt } = await boot();
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    const ben = await signup(app.url, 'Ben', 'ben@example.com');
    const { id } = await meeting(app, stt, 3, true, ana);
    for (const r of await routes(app, id, null)) expect(r.status).toBe(404);
    for (const r of await routes(app, id, ben)) expect(r.status).toBe(404);
    await untouched(app, id, ana);
    for (const r of await routes(app, id, ana)) expect(r.status).toBe(200);

    const anon = await meeting(app, stt);
    expect((await list(app, anon.id)).status).toBe(200);
  });
});
