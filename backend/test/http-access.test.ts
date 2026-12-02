import { request } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeNotesGenerator, FakeNotesTranslator, createFakeServices } from './helpers/fake-services';
import type { RunningApp } from '../src/app';
import { startTestApp } from './helpers/app';
import { signup, type Account } from './helpers/auth';
import { SAMPLE_ID, sampleView } from './helpers/sample';

// Real accounts (AUTH_REQUIRED=true): every /api/sessions/:id* route must apply the §14.4 ownership rule.

interface Reply {
  status: number;
  text: string;
  json: unknown;
}

function send(app: RunningApp, method: string, path: string, body?: string, account?: Account): Promise<Reply> {
  const headers: Record<string, string> = body ? { 'Content-Type': 'application/json' } : {};
  if (account) headers.cookie = account.cookie;
  return new Promise((resolve, reject) => {
    const req = request(`${app.url}${path}`, { method, headers }, (res) => {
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
  ['GET', `/api/sessions/${SAMPLE_ID}/export?format=docx`],
  ['GET', `/api/sessions/${SAMPLE_ID}/speakers`],
  ['PATCH', `/api/sessions/${SAMPLE_ID}/speakers/spk-1`, JSON.stringify({ displayName: 'A' })],
  ['POST', `/api/sessions/${SAMPLE_ID}/speakers/merge`, JSON.stringify({ from: ['spk-2'], into: 'spk-1' })],
];

const UNKNOWN = '00000000-0000-4000-8000-000000000000';

let app: RunningApp | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

/** AUTH_REQUIRED=true; the sample session is stored on disk only (not in memory), owned by Ana. */
async function boot() {
  const notes = new FakeNotesGenerator();
  const notesTranslator = new FakeNotesTranslator();
  app = await startTestApp({ AUTH_REQUIRED: 'true' }, createFakeServices({ notes, notesTranslator }));
  const ana = await signup(app.url, 'Ana', 'ana@example.com');
  const ben = await signup(app.url, 'Ben', 'ben@example.com');
  const view = { ...sampleView(), ownerId: ana.user.id };
  await app.context.store.init(view);
  await app.context.store.writeRecord(view);
  for (const seg of view.segments) await app.context.store.appendSegment(view.sessionId, seg);
  await app.context.store.flush(view.sessionId);
  return { app, notes, notesTranslator, ana, ben };
}

describe('ownership check on every /api/sessions/:id* route (AUTH_REQUIRED=true)', () => {
  it('anonymous callers get 401 UNAUTHENTICATED on every route, for existing, unknown and malformed ids alike', async () => {
    const { app, notes, notesTranslator } = await boot();
    for (const [method, path, body] of ROUTES) {
      for (const target of [path, path.replace(SAMPLE_ID, UNKNOWN), path.replace(SAMPLE_ID, 'x')]) {
        const res = await send(app, method, target, body);
        expect(res.status, `${method} ${target}`).toBe(401);
        expect((res.json as { error: { code: string } }).error.code).toBe('UNAUTHENTICATED');
      }
    }
    expect(notes.calls).toHaveLength(0);
    expect(notesTranslator.calls).toHaveLength(0);
  });

  it("another user's stored session answers the same 404 as an unknown session, with no side effects", async () => {
    const { app, notes, notesTranslator, ben } = await boot();
    for (const [method, path, body] of ROUTES) {
      const unknown = await send(app, method, path.replace(SAMPLE_ID, UNKNOWN), body, ben);
      const res = await send(app, method, path, body, ben);
      expect(res.status, `${method} ${path}`).toBe(404);
      expect(res.json, `${method} ${path}`).toEqual(unknown.json);
    }
    expect(notes.calls).toHaveLength(0);
    expect(notesTranslator.calls).toHaveLength(0);
  });

  it('the owner gets through on the same routes (none is a 404)', async () => {
    const { app, ana } = await boot();
    for (const [method, path, body] of ROUTES) {
      // speaker routes answer 404 for a missing speaker and the md notes for "not ready"; only the session routes must not be 404 here
      if (path.includes('/speakers/') || path.includes('format=md')) continue;
      const res = await send(app, method, path, body, ana);
      expect(res.status, `${method} ${path}`).not.toBe(404);
      expect(res.status, `${method} ${path}`).not.toBe(401);
    }
  });

  it('a malformed id is a plain 404 for a logged-in user', async () => {
    const { app, ana } = await boot();
    expect((await send(app, 'GET', '/api/sessions/x', undefined, ana)).status).toBe(404);
    expect((await send(app, 'GET', '/api/sessions/x/transcript', undefined, ana)).status).toBe(404);
    expect((await send(app, 'POST', '/api/sessions/x/notes', undefined, ana)).status).toBe(404);
    expect((await send(app, 'GET', '/api/sessions/x/speakers', undefined, ana)).status).toBe(404);
  });
});
