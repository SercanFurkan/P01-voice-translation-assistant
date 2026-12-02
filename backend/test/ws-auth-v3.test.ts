import { afterEach, describe, expect, it } from 'vitest';
import { createSpeechServices } from '@p01/speech';
import type { ErrorMessage, ExtensionTokenResponse, SessionInfoResponse } from '@p01/shared';
import type { RunningApp } from '../src/app';
import { NOTICE_VERSION } from '../src/consent/notices';
import { startTestApp } from './helpers/app';
import { signup, type Account } from './helpers/auth';
import { TestClient, startMessage } from './helpers/ws-client';

/*
 * Protocol v3 sockets get exactly the account rules of v2 sockets (ARCHITECTURE §14.4, §14.5, §16, §17.1):
 * the protocol version is negotiated only after the auth checks passed.
 */

const EXT_ORIGIN = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';

const apps: RunningApp[] = [];
const clients: TestClient[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  for (const a of apps.splice(0)) await a.close();
});

async function boot(env: Record<string, string> = {}) {
  const full = { MOCK_MODE: 'true', ALLOWED_ORIGINS: `http://localhost:5173,${EXT_ORIGIN}`, ...env };
  const app = await startTestApp(full, createSpeechServices(full));
  apps.push(app);
  return app;
}

async function connect(app: RunningApp, headers: Record<string, string> = {}) {
  const c = await TestClient.connect(app.url, { headers });
  clients.push(c);
  return c;
}

const v3Start = (config: Record<string, unknown> = {}) =>
  startMessage({ config: { sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['mic'], diarization: true, ...config } }, 3);

const fatalError = async (c: TestClient) => (await c.waitFor('error', (m) => m.fatal)) as ErrorMessage;

const get = (app: RunningApp, path: string, account?: Account) =>
  fetch(`${app.url}${path}`, { headers: account ? { cookie: account.cookie } : {} });

describe('v3 sockets and accounts (AUTH_REQUIRED=true)', () => {
  it('an anonymous browser upgrade is 401; a credential-less v3 start is fatal UNAUTHENTICATED', async () => {
    const app = await boot({ AUTH_REQUIRED: 'true' });
    expect(await TestClient.rejectedStatus(app.url, { headers: { origin: 'http://localhost:5173' } })).toBe(401);
    const c = await connect(app);
    c.send(v3Start());
    expect((await fatalError(c)).error.code).toBe('UNAUTHENTICATED');
    expect((await c.waitClosed()).code).toBe(1008);
  });

  it('the owner starts and resumes over v3; another user and an anonymous client cannot resume it', async () => {
    const app = await boot({ AUTH_REQUIRED: 'true' });
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    const ben = await signup(app.url, 'Ben', 'ben@example.com');
    const c = await connect(app, { cookie: ana.cookie });
    c.send(v3Start());
    const started = await c.waitFor('session.started');
    expect(started.config).toMatchObject({ diarization: true });
    c.sendAudioMs(3000);
    expect((await get(app, `/api/sessions/${started.sessionId}`, ana)).status).toBe(200);
    expect((await get(app, `/api/sessions/${started.sessionId}`, ben)).status).toBe(404);
    c.close();
    await c.waitClosed();

    const resume = { type: 'session.resume', protocolVersion: 3, sessionId: started.sessionId, resumeToken: started.resumeToken };
    const thief = await connect(app, { cookie: ben.cookie });
    thief.send(resume);
    expect((await fatalError(thief)).error.code).toBe('SESSION_NOT_FOUND');

    const anonymous = await connect(app);
    anonymous.send(resume);
    expect((await fatalError(anonymous)).error.code).toBe('UNAUTHENTICATED');

    const back = await connect(app, { cookie: ana.cookie });
    back.send(resume);
    const snapshot = await back.waitFor('session.snapshot');
    // A v3 snapshot: it carries the speaker list (v2 snapshots never do).
    expect(snapshot).toHaveProperty('speakers');
  });
});

describe('v3 sockets from the extension', () => {
  it('without auth {token} a v3 start is fatal UNAUTHENTICATED, also when AUTH_REQUIRED=false', async () => {
    const app = await boot();
    const c = await connect(app, { origin: EXT_ORIGIN });
    c.send(v3Start());
    expect((await fatalError(c)).error.code).toBe('UNAUTHENTICATED');
  });

  it('auth {token} first, then the v3 session belongs to the token user', async () => {
    const app = await boot({ AUTH_REQUIRED: 'true' });
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    const ben = await signup(app.url, 'Ben', 'ben@example.com');
    const res = await fetch(`${app.url}/api/extension/token`, { method: 'POST', headers: { cookie: ana.cookie } });
    const { token } = (await res.json()) as ExtensionTokenResponse;
    const c = await connect(app, { origin: EXT_ORIGIN });
    c.send({ type: 'auth', token });
    c.send(v3Start());
    const started = await c.waitFor('session.started');
    expect((await get(app, `/api/sessions/${started.sessionId}`, ana)).status).toBe(200);
    expect((await get(app, `/api/sessions/${started.sessionId}/speakers`, ben)).status).toBe(404);
  });
});

describe('v3 sockets and the recording consent (REQUIRE_CONSENT=true)', () => {
  it('a v3 start without consent is fatal CONSENT_REQUIRED; with consent it starts and stores it', async () => {
    const app = await boot({ REQUIRE_CONSENT: 'true' });
    const c1 = await connect(app);
    c1.send(v3Start());
    expect((await fatalError(c1)).error.code).toBe('CONSENT_REQUIRED');

    const c2 = await connect(app);
    c2.send(v3Start({ consent: { noticeVersion: NOTICE_VERSION, method: 'user_confirmed', confirmedAt: new Date().toISOString() } }));
    const started = await c2.waitFor('session.started');
    const info = (await (await get(app, `/api/sessions/${started.sessionId}`)).json()) as SessionInfoResponse;
    expect(info.consent).toMatchObject({ noticeVersion: NOTICE_VERSION, method: 'user_confirmed' });
  });
});
