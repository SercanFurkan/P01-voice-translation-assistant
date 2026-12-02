import { request } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeNotesGenerator, FakeNotesTranslator, createFakeServices } from './helpers/fake-services';
import type { RunningApp } from '../src/app';
import { startTestApp } from './helpers/app';
import { SAMPLE_ID, sampleView } from './helpers/sample';

// The owner hook is the only thing mocked; every /api/sessions/:id* route must ask it and answer 404 on false.
const access = vi.hoisted(() => ({ allow: true, calls: [] as string[] }));
vi.mock('../src/http/access', () => ({
  canAccessSession: (_ctx: unknown, id: string) => {
    access.calls.push(id);
    return access.allow;
  },
}));

interface Reply {
  status: number;
  text: string;
  json: unknown;
}

function send(app: RunningApp, method: string, path: string, body?: string): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(`${app.url}${path}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {} }, (res) => {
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
        resolve({ status: res.statusCode ?? 0, text, json });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

const ROUTES: Array<[string, string, string?]> = [
  ['GET', `/api/sessions/${SAMPLE_ID}`],
  ['GET', `/api/sessions/${SAMPLE_ID}/transcript?format=md`],
  ['GET', `/api/sessions/${SAMPLE_ID}/notes`],
  ['GET', `/api/sessions/${SAMPLE_ID}/notes?format=md`],
  ['POST', `/api/sessions/${SAMPLE_ID}/notes`],
  ['POST', `/api/sessions/${SAMPLE_ID}/notes/en`],
  ['GET', `/api/sessions/${SAMPLE_ID}/speakers`],
  ['PATCH', `/api/sessions/${SAMPLE_ID}/speakers/spk-1`, JSON.stringify({ displayName: 'A' })],
  ['POST', `/api/sessions/${SAMPLE_ID}/speakers/merge`, JSON.stringify({ from: ['spk-2'], into: 'spk-1' })],
];

let app: RunningApp | undefined;
afterEach(async () => {
  access.allow = true;
  access.calls.length = 0;
  await app?.close();
  app = undefined;
});

async function boot() {
  const notes = new FakeNotesGenerator();
  const notesTranslator = new FakeNotesTranslator();
  app = await startTestApp({}, createFakeServices({ notes, notesTranslator }));
  const view = sampleView();
  await app.context.store.init(view);
  await app.context.store.writeRecord(view);
  for (const seg of view.segments) await app.context.store.appendSegment(view.sessionId, seg);
  await app.context.store.flush(view.sessionId);
  return { app, notes, notesTranslator };
}

describe('owner hook on every /api/sessions/:id* route', () => {
  it('false answers the same 404 as an unknown session, with no side effects', async () => {
    const { app, notes, notesTranslator } = await boot();
    const unknown = await send(app, 'GET', '/api/sessions/00000000-0000-4000-8000-000000000000');
    expect(unknown.status).toBe(404);

    access.allow = false;
    access.calls.length = 0;
    for (const [method, path, body] of ROUTES) {
      const res = await send(app, method, path, body);
      expect(res.status, `${method} ${path}`).toBe(404);
      expect(res.json, `${method} ${path}`).toEqual(unknown.json);
    }
    expect(access.calls).toEqual(ROUTES.map(() => SAMPLE_ID));
    expect(notes.calls).toHaveLength(0);
    expect(notesTranslator.calls).toHaveLength(0);
  });

  it('true lets the same routes through (none is a 404)', async () => {
    const { app } = await boot();
    for (const [method, path, body] of ROUTES) {
      // speaker routes answer 404 for a missing speaker and the md notes for "not ready"; only the session routes must not be 404 here
      if (path.includes('/speakers/') || path.includes('format=md')) continue;
      const res = await send(app, method, path, body);
      expect(res.status, `${method} ${path}`).not.toBe(404);
    }
    expect(access.calls.length).toBeGreaterThan(0);
  });

  it('a malformed id never reaches the hook', async () => {
    const { app } = await boot();
    access.calls.length = 0;
    expect((await send(app, 'GET', '/api/sessions/x')).status).toBe(404);
    expect((await send(app, 'GET', '/api/sessions/x/transcript')).status).toBe(404);
    expect((await send(app, 'POST', '/api/sessions/x/notes')).status).toBe(404);
    expect(access.calls).toEqual([]);
  });
});
