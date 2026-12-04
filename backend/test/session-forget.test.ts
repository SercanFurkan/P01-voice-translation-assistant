import { afterEach, describe, expect, it } from 'vitest';
import { createSpeechServices } from '@p01/speech';
import type { RunningApp } from '../src/app';
import { parseConfig } from '../src/config';
import { silentLogger } from '../src/log';
import { SessionManager } from '../src/session/session-manager';
import type { SessionStore } from '../src/storage/session-store';
import { startTestApp } from './helpers/app';
import { deferred } from './helpers/fakes';
import { SAMPLE_ID, sampleView } from './helpers/sample';
import { TestClient, startMessage } from './helpers/ws-client';

const apps: RunningApp[] = [];
const clients: TestClient[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  for (const a of apps.splice(0)) await a.close();
});

async function boot() {
  const env = { MOCK_MODE: 'true' };
  const app = await startTestApp(env, createSpeechServices(env));
  apps.push(app);
  return app;
}

describe('SessionManager.forget / loadedIds', () => {
  it('a running meeting is live: nothing changes', async () => {
    const app = await boot();
    const c = await TestClient.connect(app.url);
    clients.push(c);
    c.send(startMessage());
    const { sessionId } = await c.waitFor('session.started');
    expect(app.context.sessions.loadedIds().has(sessionId)).toBe(true);
    expect(await app.context.sessions.forget(sessionId)).toBe('live');
    expect(app.context.sessions.get(sessionId)).toBeDefined();
    // 'live' must not leave the id protected
    expect(app.context.sessions.get(sessionId)?.state).toBe('active');
  });

  it('an ended meeting is disposed and removed from memory', async () => {
    const app = await boot();
    const c = await TestClient.connect(app.url);
    clients.push(c);
    c.send(startMessage());
    const { sessionId } = await c.waitFor('session.started');
    c.send({ type: 'session.end' });
    await c.waitFor('session.ended');
    expect(await app.context.sessions.forget(sessionId)).toBe('ok');
    expect(app.context.sessions.get(sessionId)).toBeUndefined();
    expect(app.context.sessions.loadedIds().has(sessionId)).toBe(false);
  });

  it('an unknown id is ok', async () => {
    const app = await boot();
    expect(await app.context.sessions.forget('11111111-1111-4111-8111-111111111111')).toBe('ok');
  });

  it('a restore in flight does not re-add a forgotten meeting; unforget ends the protection', async () => {
    const gate = deferred<ReturnType<typeof sampleView> | null>();
    let calls = 0;
    const store = { load: () => (++calls === 1 ? gate.promise : Promise.resolve(sampleView())), flush: async () => {} } as unknown as SessionStore;
    const manager = new SessionManager({
      config: parseConfig({ DATA_DIR: '/nonexistent' }),
      services: createSpeechServices({ MOCK_MODE: 'true' }),
      log: silentLogger,
      store,
    });
    const restoring = manager.regenerateNotes(SAMPLE_ID); // starts a restore
    await Promise.resolve();
    const forgetting = manager.forget(SAMPLE_ID);
    gate.resolve(sampleView());
    expect(await forgetting).toBe('ok');
    expect(await restoring).toBe('not_found');
    expect(manager.get(SAMPLE_ID)).toBeUndefined();
    // still protected until unforget
    expect(await manager.regenerateNotes(SAMPLE_ID)).toBe('not_found');
    manager.unforget(SAMPLE_ID);
    expect(await manager.regenerateNotes(SAMPLE_ID)).not.toBe('not_found');
    await manager.shutdown();
  });
});
