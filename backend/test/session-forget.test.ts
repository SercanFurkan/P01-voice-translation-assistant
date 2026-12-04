import { afterEach, describe, expect, it, vi } from 'vitest';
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
    const store = { load: () => (++calls === 1 ? gate.promise : Promise.resolve(sampleView())), flush: async () => {}, forget: () => {} } as unknown as SessionStore;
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

  const manager = (store: SessionStore) =>
    new SessionManager({ config: parseConfig({ DATA_DIR: '/nonexistent' }), services: createSpeechServices({ MOCK_MODE: 'true' }), log: silentLogger, store });

  it('disposes the in-memory (restored) session, clears its timer and removes it', async () => {
    const m = manager({ load: async () => sampleView(), flush: async () => {}, forget: () => {} } as unknown as SessionStore);
    await m.regenerateNotes(SAMPLE_ID); // restores the session into memory
    const restored = m.get(SAMPLE_ID)!;
    expect(restored).toBeDefined();
    const dispose = vi.spyOn(restored, 'dispose');
    expect(await m.forget(SAMPLE_ID)).toBe('ok');
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(m.get(SAMPLE_ID)).toBeUndefined();
    await m.shutdown();
  });

  it('waits for the store to flush queued writes before it answers (so a folder rm cannot be undone by a late write)', async () => {
    const gate = deferred<void>();
    const flushed: string[] = [];
    const m = manager({ load: async () => null, forget: () => {}, flush: async (id: string) => { flushed.push(id); await gate.promise; } } as unknown as SessionStore);
    let done = false;
    const forgetting = m.forget(SAMPLE_ID).then((r) => ((done = true), r));
    await new Promise((r) => setTimeout(r, 10));
    expect(flushed).toEqual([SAMPLE_ID]);
    expect(done).toBe(false);
    gate.resolve();
    expect(await forgetting).toBe('ok');
  });

  it('forget tells the store to drop what it remembers (failed-init view, dirty flag), also when a meeting is evicted', async () => {
    const forgotten: string[] = [];
    const m = new SessionManager({
      config: parseConfig({ DATA_DIR: '/nonexistent' }),
      services: createSpeechServices({ MOCK_MODE: 'true' }),
      log: silentLogger,
      retentionMs: 5,
      store: { load: async () => sampleView(), flush: async () => {}, forget: (id: string) => void forgotten.push(id) } as unknown as SessionStore,
    });
    expect(await m.forget(SAMPLE_ID)).toBe('ok');
    expect(forgotten).toEqual([SAMPLE_ID]);
    m.unforget(SAMPLE_ID);
    await m.regenerateNotes(SAMPLE_ID); // restores into memory; ended sessions are evicted after retentionMs
    for (let i = 0; i < 50 && m.get(SAMPLE_ID); i++) await new Promise((r) => setTimeout(r, 20));
    expect(m.get(SAMPLE_ID)).toBeUndefined();
    expect(forgotten).toEqual([SAMPLE_ID, SAMPLE_ID]);
    await m.shutdown();
  });

  it('resume answers SESSION_NOT_FOUND for another user\'s session even when its owner is blocked', async () => {
    const app = await boot();
    const sessions = app.context.sessions;
    const sink = new (await import('./helpers/fakes')).CapturingSink();
    const mine = await sessions.start({ sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['mic'] }, sink, 'owner-1');
    sessions.blockUser('owner-1');
    expect(() => sessions.resume(mine.id, mine.resumeToken, sink, (o) => o === 'someone-else')).toThrowError(expect.objectContaining({ code: 'SESSION_NOT_FOUND' }));
    expect(() => sessions.resume(mine.id, mine.resumeToken, sink, (o) => o === 'owner-1')).toThrowError(expect.objectContaining({ code: 'INVALID_STATE' }));
    sessions.unblockUser('owner-1');
    await mine.end('user');
  });

  it('blockUser refuses session.start and resume of that user only, until unblockUser', async () => {
    const app = await boot();
    const manager2 = app.context.sessions;
    manager2.blockUser('u-blocked');
    const sink = new (await import('./helpers/fakes')).CapturingSink();
    await expect(manager2.start({ sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['mic'] }, sink, 'u-blocked')).rejects.toMatchObject({ code: 'INVALID_STATE', message: 'This account is being deleted.' });
    expect(manager2.runningCount()).toBe(0);
    const other = await manager2.start({ sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['mic'] }, sink, 'someone-else');
    expect(manager2.hasLiveSessionOf('someone-else')).toBe(true);
    expect(manager2.hasLiveSessionOf('u-blocked')).toBe(false);
    manager2.unblockUser('u-blocked');
    const mine = await manager2.start({ sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['mic'] }, sink, 'u-blocked');
    manager2.blockUser('u-blocked');
    expect(() => manager2.resume(mine.id, mine.resumeToken, sink)).toThrowError(expect.objectContaining({ code: 'INVALID_STATE' }));
    manager2.unblockUser('u-blocked');
    expect(() => manager2.resume(mine.id, mine.resumeToken, sink)).not.toThrow();
    await other.end('user');
    await mine.end('user');
  });
});
