import { cpSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createSpeechServices } from '@p01/speech';
import type { SearchResponse, SessionListResponse } from '@p01/shared';
import { startApp, type RunningApp } from '../src/app';
import { createLogger } from '../src/log';
import { signup } from './helpers/auth';
import { makeTmpDir } from './helpers/tmp';
import { TestClient, startMessage } from './helpers/ws-client';

const LEGACY_DIR = fileURLToPath(new URL('./fixtures/legacy-v1/', import.meta.url));
const apps: RunningApp[] = [];
const clients: TestClient[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  for (const a of apps.splice(0)) await a.close();
});

/** Texts that must never reach a log line at info or above (ARCHITECTURE §20.14). */
const FORBIDDEN = [
  'Merhaba, herkese', // imported transcript
  'Release planning', // imported notes title
  'Ship version 2 on Friday', // imported decision
  'Update the docs', // imported action item
  'Ahmet', // action item owner
  'Gizli Baslik Zeta', // user title
  'zorlu-sorgu-kelimesi', // search query
  'password-123',
];

describe('log capture over the whole meeting life (ARCHITECTURE §20.14)', () => {
  it('import, list, search, rename, delete, export and account deletion log no text, query or title', async () => {
    const dataDir = makeTmpDir('p01-log-');
    mkdirSync(join(dataDir, 'sessions'), { recursive: true });
    cpSync(join(LEGACY_DIR, 'aaaaaaaa-0000-4000-8000-000000000001'), join(dataDir, 'sessions', 'aaaaaaaa-0000-4000-8000-000000000001'), { recursive: true });

    const lines: string[] = [];
    const env = { MOCK_MODE: 'true', PORT: '0', HOST: '127.0.0.1', DATA_DIR: dataDir, SESSION_RETENTION_DAYS: '30' };
    const app = await startApp({
      env,
      services: createSpeechServices(env),
      logger: createLogger({ level: 'info', sink: (l) => lines.push(l), secrets: ['password-123'] }),
    });
    apps.push(app);
    const json = (path: string, init: RequestInit = {}, cookie?: string) =>
      fetch(`${app.url}${path}`, { ...init, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(init.body ? { 'Content-Type': 'application/json' } : {}) } });

    // the import happened at startup
    expect(lines.some((l) => l.includes('legacy import'))).toBe(true);
    const ana = await signup(app.url, 'Ana', 'ana@example.com');

    // a live meeting owned by Ana
    const c = await TestClient.connect(app.url, { headers: { Cookie: ana.cookie } });
    clients.push(c);
    c.send(startMessage());
    await c.waitFor('session.started');
    c.sendAudioMs(6000);
    await c.waitFor('translation.final', (m) => m.segmentId === 'seg-000002');
    c.send({ type: 'session.end' });
    await c.waitFor('session.ended');

    // list, search (imported text and a query), rename, delete
    const list = (await (await json('/api/sessions', {}, ana.cookie)).json()) as SessionListResponse;
    expect(list.items.length).toBeGreaterThanOrEqual(2);
    const imported = list.items.find((i) => i.sessionId === 'aaaaaaaa-0000-4000-8000-000000000001')!;
    expect(imported).toBeDefined();
    const found = (await (await json('/api/sessions/search?q=Ship%20version', {}, ana.cookie)).json()) as SearchResponse;
    expect(found.items.length).toBeGreaterThan(0);
    await json('/api/sessions/search?q=zorlu-sorgu-kelimesi', {}, ana.cookie);
    await json('/api/sessions/search?q=x', {}, ana.cookie); // 400
    const renamed = await json(`/api/sessions/${imported.sessionId}`, { method: 'PATCH', body: JSON.stringify({ title: 'Gizli Baslik Zeta' }) }, ana.cookie);
    expect(renamed.status).toBe(200);
    expect((await json(`/api/sessions/${imported.sessionId}`, { method: 'DELETE' }, ana.cookie)).status).toBe(204);

    // account export and deletion
    expect((await json('/api/account/export', {}, ana.cookie)).status).toBe(200);
    expect((await json('/api/account', { method: 'DELETE', body: JSON.stringify({ password: 'wrong-password' }) }, ana.cookie)).status).toBe(403);
    expect((await json('/api/account', { method: 'DELETE', body: JSON.stringify({ password: 'password-123' }) }, ana.cookie)).status).toBe(204);

    const log = lines.join('\n');
    for (const text of FORBIDDEN) expect(log, text).not.toContain(text);
    // the useful lines exist
    for (const msg of ['legacy import', 'meeting deleted', 'account exported', 'account deleted']) expect(log).toContain(msg);
  });
});
