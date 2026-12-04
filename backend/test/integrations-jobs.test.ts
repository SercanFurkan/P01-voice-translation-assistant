import { afterEach, describe, expect, it } from 'vitest';
import { createSpeechServices } from '@p01/speech';
import type { ApiErrorResponse, ExportJob, ExportJobUpdateMessage } from '@p01/shared';
import { startTestApp } from './helpers/app';
import { post, signup, type Account } from './helpers/auth';
import { createFakeServices, FakeNotesGenerator, FakeNotesTranslator, fakeNotes } from './helpers/fake-services';
import { CapturingSink, FakeStt, tick } from './helpers/fakes';
import { bootIntegrations, connect, get, login, startConnect, stopIntegrations, TEST_KEY, type IntegrationHarness } from './helpers/integrations';
import { TestClient, startMessage } from './helpers/ws-client';

let h: IntegrationHarness;
const clients: TestClient[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  if (h) await stopIntegrations(h);
});

const SENTENCE = 'Benzersiz toplanti cumlesi 98765';
const PARENT_RAW = '0123456789abcdef0123456789ABCDEF';
const PARENT = '01234567-89ab-cdef-0123-456789abcdef';

async function boot(env: Record<string, string> = {}) {
  const stt = new FakeStt();
  const notes = new FakeNotesGenerator();
  notes.impl = async (req) => fakeNotes({ sessionId: req.sessionId, language: req.language, title: 'Toplanti basligi XYZ' });
  h = await bootIntegrations({ LIVE_NOTES: 'false', ...env }, createFakeServices({ stt, notes, notesTranslator: new FakeNotesTranslator() }));
  const ana = await signup(h.app.url, 'Ana', 'ana@example.com');
  const bob = await signup(h.app.url, 'Bob', 'bob@example.com');
  return { stt, ana, bob, base: h.app.url };
}

/** A finished meeting owned by `owner` with one spoken sentence. */
async function meeting(stt: FakeStt, owner: Account | null) {
  const session = await h.app.context.sessions.start(
    { sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['mic'], notesLanguages: ['tr'] },
    new CapturingSink(),
    owner?.user.id ?? null,
  );
  stt.current.final(SENTENCE, 'tr', 0, 1000);
  await tick();
  await session.end('user');
  await session.settled();
  return session.id;
}

const exportReq = (base: string, id: string, destination: string, cookie: string | undefined, body: unknown = {}, headers: Record<string, string> = {}) =>
  post(`${base}/api/sessions/${id}/export/${destination}`, body, { ...(cookie ? { Cookie: cookie } : {}), ...headers });
const errorOf = async (res: Response) => ((await res.json()) as ApiErrorResponse).error;
const getJob = async (base: string, jobId: string, cookie: string) => (await (await get(`${base}/api/export-jobs/${jobId}`, cookie)).json()) as ExportJob;
async function finished(base: string, jobId: string, cookie: string): Promise<ExportJob> {
  await h.app.context.integrations.jobs.whenIdle();
  return getJob(base, jobId, cookie);
}

describe('POST /api/sessions/:id/export/:destination: validation', () => {
  it('401 without a cookie even when AUTH_REQUIRED=false; 404 for an unknown destination', async () => {
    const { stt, ana, base } = await boot();
    const id = await meeting(stt, ana);
    expect((await exportReq(base, id, 'notion', undefined)).status).toBe(401);
    expect((await exportReq(base, id, 'dropbox', ana.cookie)).status).toBe(404);
  });

  it('403 for a foreign Origin', async () => {
    const { stt, ana, base } = await boot();
    const id = await meeting(stt, ana);
    expect((await exportReq(base, id, 'notion', ana.cookie, {}, { Origin: 'https://evil.example' })).status).toBe(403);
  });

  it.each([
    ['bad lang', 'notion', { lang: 'xx' }],
    ['lang not a number', 'notion', { lang: 5 }],
    ['empty include', 'notion', { include: [] }],
    ['unknown include', 'notion', { include: ['summary'] }],
    ['duplicate include', 'notion', { include: ['notes', 'notes'] }],
    ['include as a string', 'notion', { include: 'notes' }],
    ['short parentPageId', 'notion', { parentPageId: 'abc' }],
    ['parentPageId path', 'notion', { parentPageId: '../../v1/users' }],
    ['folderId with a slash', 'google-docs', { folderId: 'a/b' }],
    ['folderId too long', 'google-docs', { folderId: 'a'.repeat(201) }],
    ['body not an object', 'notion', [] as unknown],
  ])('400 INVALID_MESSAGE: %s', async (_n, destination, body) => {
    const { stt, ana, base } = await boot();
    const id = await meeting(stt, ana);
    await connect(base, destination, ana.cookie);
    const res = await exportReq(base, id, destination, ana.cookie, body);
    expect(res.status).toBe(400);
    expect((await errorOf(res)).code).toBe('INVALID_MESSAGE');
  });

  it('400 for a lang that is not a session language; 409 INVALID_STATE for notes that are not ready', async () => {
    const { stt, ana, base } = await boot();
    const id = await meeting(stt, ana);
    await connect(base, 'notion', ana.cookie);
    expect((await exportReq(base, id, 'notion', ana.cookie, { lang: 'de' })).status).toBe(400);
    // a session that is still running has no notes yet
    const live = await h.app.context.sessions.start({ sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['mic'], notesLanguages: ['tr'] }, new CapturingSink(), ana.user.id);
    const res = await exportReq(base, live.id, 'notion', ana.cookie, { include: ['notes'] });
    expect(res.status).toBe(409);
    expect((await errorOf(res)).code).toBe('INVALID_STATE');
    expect((await exportReq(base, live.id, 'notion', ana.cookie, { include: ['transcript'] })).status).toBe(202);
  });

  it('404 for an unknown session and for another user\'s session (same body)', async () => {
    const { stt, ana, bob, base } = await boot();
    const id = await meeting(stt, ana);
    await connect(base, 'notion', bob.cookie);
    const other = await exportReq(base, id, 'notion', bob.cookie);
    const unknown = await exportReq(base, '00000000-0000-4000-8000-000000000000', 'notion', bob.cookie);
    expect(other.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(await errorOf(other)).toEqual(await errorOf(unknown));
    expect(h.fakes.notion.count('POST', '/v1/pages')).toBe(0);
  });

  it('409 INTEGRATION_NOT_CONNECTED; 409 INTEGRATION_AUTH_FAILED when the connection needs reauth', async () => {
    const { stt, ana, base } = await boot();
    const id = await meeting(stt, ana);
    const none = await exportReq(base, id, 'google-docs', ana.cookie);
    expect(none.status).toBe(409);
    expect((await errorOf(none)).code).toBe('INTEGRATION_NOT_CONNECTED');
    await connect(base, 'google-docs', ana.cookie);
    h.app.context.integrations.markNeedsReauth(ana.user.id, 'google-docs');
    const stale = await exportReq(base, id, 'google-docs', ana.cookie);
    expect(stale.status).toBe(409);
    expect(await errorOf(stale)).toMatchObject({ code: 'INTEGRATION_AUTH_FAILED', retryable: false });
  });

  it('503 when integrations are disabled', async () => {
    const { stt, ana, base } = await boot({ TOKEN_ENCRYPTION_KEY: '' });
    const id = await meeting(stt, ana);
    const res = await exportReq(base, id, 'notion', ana.cookie);
    expect(res.status).toBe(503);
    expect((await get(`${base}/api/export-jobs/x`, ana.cookie)).status).toBe(503);
  });
});

describe('export jobs', () => {
  it('Notion: 202 {jobId}, pending → done with the page URL; content reaches Notion; parent id normalised', async () => {
    const { stt, ana, base } = await boot();
    const id = await meeting(stt, ana);
    await connect(base, 'notion', ana.cookie);
    const res = await exportReq(base, id, 'notion', ana.cookie, { parentPageId: PARENT_RAW, lang: 'all', include: ['transcript'] });
    expect(res.status).toBe(202);
    const { jobId } = (await res.json()) as { jobId: string };
    expect(jobId).toMatch(/^[0-9a-f-]{36}$/);
    const job = await finished(base, jobId, ana.cookie);
    expect(job).toMatchObject({ jobId, sessionId: id, destination: 'notion', status: 'done', url: 'https://www.notion.so/fake-page' });
    expect(job.error).toBeUndefined();
    expect(Date.parse(job.createdAt)).not.toBeNaN();
    const page = h.fakes.notion.requests.find((r) => r.path === '/v1/pages')!.json();
    expect(page.parent).toEqual({ page_id: PARENT });
    expect(JSON.stringify(page)).toContain(SENTENCE);
  });

  it('Google Docs: done with the webViewLink; folder id goes into parents', async () => {
    const { stt, ana, base } = await boot();
    const id = await meeting(stt, ana);
    await connect(base, 'google-docs', ana.cookie);
    const { jobId } = (await (await exportReq(base, id, 'google-docs', ana.cookie, { folderId: 'folder-1' })).json()) as { jobId: string };
    const job = await finished(base, jobId, ana.cookie);
    expect(job).toMatchObject({ destination: 'google-docs', status: 'done', url: 'https://docs.google.com/document/d/doc1/edit' });
    const body = h.fakes.google.requests.find((r) => r.path === '/upload/drive/v3/files')!.text();
    expect(body).toContain('"parents":["folder-1"]');
    expect(body).toContain(SENTENCE);
  });

  it('pending → failed: a provider error is stored with code, message and retryable', async () => {
    const { stt, ana, base } = await boot();
    const id = await meeting(stt, ana);
    await connect(base, 'notion', ana.cookie);
    h.fakes.notion.on('POST', '/v1/pages', { status: 400, json: { message: 'leaks ' + SENTENCE } });
    const { jobId } = (await (await exportReq(base, id, 'notion', ana.cookie, { parentPageId: PARENT })).json()) as { jobId: string };
    const job = await finished(base, jobId, ana.cookie);
    expect(job.status).toBe('failed');
    expect(job.error).toMatchObject({ code: 'EXPORT_FAILED', retryable: false });
    expect(JSON.stringify(job)).not.toContain(SENTENCE);
    expect(job.url).toBeUndefined();
  });

  it('a rejected token fails the job with INTEGRATION_AUTH_FAILED and the next export answers 409', async () => {
    const { stt, ana, base } = await boot();
    const id = await meeting(stt, ana);
    await connect(base, 'notion', ana.cookie);
    h.fakes.notion.on('POST', '/v1/pages', { status: 401 });
    const { jobId } = (await (await exportReq(base, id, 'notion', ana.cookie, { parentPageId: PARENT })).json()) as { jobId: string };
    expect((await finished(base, jobId, ana.cookie)).error).toMatchObject({ code: 'INTEGRATION_AUTH_FAILED', retryable: false });
    const again = await exportReq(base, id, 'notion', ana.cookie);
    expect(again.status).toBe(409);
    expect((await errorOf(again)).code).toBe('INTEGRATION_AUTH_FAILED');
    const list = (await (await get(`${base}/api/integrations`, ana.cookie)).json()) as { providers: Array<{ status: string }> };
    expect(list.providers[0]!.status).toBe('needs_reauth');
  });

  it('GET: another user\'s job and an unknown id both answer 404 with the same body; 401 without a cookie', async () => {
    const { stt, ana, bob, base } = await boot();
    const id = await meeting(stt, ana);
    await connect(base, 'google-docs', ana.cookie);
    const { jobId } = (await (await exportReq(base, id, 'google-docs', ana.cookie)).json()) as { jobId: string };
    await h.app.context.integrations.jobs.whenIdle();
    const other = await get(`${base}/api/export-jobs/${jobId}`, bob.cookie);
    const unknown = await get(`${base}/api/export-jobs/nope`, ana.cookie);
    expect(other.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(await errorOf(other)).toEqual(await errorOf(unknown));
    expect((await get(`${base}/api/export-jobs/${jobId}`)).status).toBe(401);
    expect((await get(`${base}/api/export-jobs/${jobId}`, ana.cookie)).status).toBe(200);
  });

  it('allows at most 3 pending jobs per user (429 RATE_LIMITED, retryable), runs 2 at a time', async () => {
    const { stt, ana, base } = await boot();
    const id = await meeting(stt, ana);
    await connect(base, 'google-docs', ana.cookie);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let inFlight = 0;
    let maxInFlight = 0;
    h.fakes.google.on('POST', '/upload/drive/v3/files', async () => {
      maxInFlight = Math.max(maxInFlight, ++inFlight);
      await gate;
      inFlight--;
      return { json: { id: 'd', webViewLink: 'https://docs.google.com/d' } };
    });
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const res = await exportReq(base, id, 'google-docs', ana.cookie);
      expect(res.status).toBe(202);
      ids.push(((await res.json()) as { jobId: string }).jobId);
    }
    const fourth = await exportReq(base, id, 'google-docs', ana.cookie);
    expect(fourth.status).toBe(429);
    expect(await errorOf(fourth)).toMatchObject({ code: 'RATE_LIMITED', retryable: true });
    expect((await getJob(base, ids[2]!, ana.cookie)).status).toBe('pending');
    release();
    await h.app.context.integrations.jobs.whenIdle();
    expect(maxInFlight).toBe(2);
    for (const j of ids) expect((await getJob(base, j, ana.cookie)).status).toBe('done');
    expect((await exportReq(base, id, 'google-docs', ana.cookie)).status).toBe(202);
  });

  it('a server restart turns pending jobs into failed + retryable', async () => {
    const { ana } = await boot();
    const dataDir = h.app.config.dataDir;
    const row = h.app.context.integrations.jobStore.create({ userId: ana.user.id, sessionId: 's', destination: 'notion', now: Date.now() });
    await h.app.close();
    const second = await startTestApp({ MOCK_MODE: 'true', DATA_DIR: dataDir, TOKEN_ENCRYPTION_KEY: '' });
    try {
      expect(second.context.integrations.jobStore.find(row.id)).toMatchObject({
        status: 'failed',
        errorCode: 'EXPORT_FAILED',
        errorMessage: 'Interrupted by a server restart.',
        retryable: true,
      });
    } finally {
      await second.close();
    }
  });
});

describe('WebSocket push of job updates', () => {
  it('reaches the owner\'s v3 socket, not the owner\'s v2 socket and not another user', async () => {
    const full = { MOCK_MODE: 'true', LIVE_NOTES: 'false', USER_SESSION_LIMIT: '5' };
    h = await bootIntegrations(full, createSpeechServices(full));
    const ana = await signup(h.app.url, 'Ana', 'ana@example.com');
    const bob = await signup(h.app.url, 'Bob', 'bob@example.com');
    await connect(h.app.url, 'google-docs', ana.cookie);

    const open = async (account: Account, version: 2 | 3) => {
      const c = await TestClient.connect(h.app.url, { headers: { Cookie: account.cookie } });
      clients.push(c);
      c.send(startMessage({}, version));
      return c;
    };
    const anaV3 = await open(ana, 3);
    const anaV3b = await open(ana, 3);
    const anaV2 = await open(ana, 2);
    const bobV3 = await open(bob, 3);
    const started = await anaV3.waitFor('session.started');
    await Promise.all([anaV3b, anaV2, bobV3].map((c) => c.waitFor('session.started')));

    const res = await exportReq(h.app.url, started.sessionId, 'google-docs', ana.cookie);
    expect(res.status).toBe(202);
    const { jobId } = (await res.json()) as { jobId: string };
    const done = (await anaV3.waitFor('export.job', (m) => m.job.status === 'done')) as ExportJobUpdateMessage;
    expect(done.job).toMatchObject({ jobId, destination: 'google-docs', status: 'done', url: 'https://docs.google.com/document/d/doc1/edit' });
    expect(anaV3.ofType('export.job').map((m) => m.job.status)).toEqual(['pending', 'done']);
    await anaV3b.waitFor('export.job', (m) => m.job.status === 'done');

    await tick();
    for (const other of [anaV2, bobV3]) {
      expect(other.rawFrames.some((f) => f.includes('export.job'))).toBe(false);
      expect(other.rawFrames.some((f) => f.includes(jobId))).toBe(false);
    }
  });
});

describe('logging (§18.8)', () => {
  it('never logs tokens, secrets, codes, state, verifier, content, titles or ids of the destination', async () => {
    const { stt, ana, base } = await boot();
    const id = await meeting(stt, ana);
    h.logLines.length = 0;
    const secrets: string[] = [];

    // connect → callback for both providers (debug logger, no scrubbing: what the code logs is what we inspect)
    const code = 'CODE-uniq-7731';
    for (const provider of ['notion', 'google-docs']) {
      const { state } = await startConnect(base, provider, ana.cookie);
      secrets.push(state);
      const res = await get(`${base}/api/integrations/${provider}/callback?code=${code}&state=${encodeURIComponent(state)}`, ana.cookie);
      expect(res.status).toBe(302);
    }
    secrets.push(code);
    const verifier = new URLSearchParams(h.fakes.google.requests.find((r) => r.path === '/token')!.text()).get('code_verifier')!;
    secrets.push(verifier);

    // a bad state and a denied connect are logged too
    await get(`${base}/api/integrations/notion/callback?code=${code}&state=BAD-STATE-uniq-1`, ana.cookie);
    secrets.push('BAD-STATE-uniq-1');

    // both exports, one of them after a proactive token refresh, plus one failing export
    h.fakes.google.on('POST', '/token', { json: { access_token: 'google-access-2', refresh_token: 'google-refresh-2', expires_in: 3600 } });
    h.clock.now += 3600_000;
    const folderId = 'folder-uniq-4412';
    const exports = [
      exportReq(base, id, 'notion', ana.cookie, { parentPageId: PARENT_RAW }),
      exportReq(base, id, 'google-docs', ana.cookie, { folderId }),
    ];
    for (const res of await Promise.all(exports)) expect(res.status).toBe(202);
    await h.app.context.integrations.jobs.whenIdle();
    h.fakes.notion.on('POST', '/v1/pages', { status: 500, json: { message: SENTENCE } });
    const failing = await exportReq(base, id, 'notion', ana.cookie, { parentPageId: PARENT_RAW });
    expect(failing.status).toBe(202);
    await h.app.context.integrations.jobs.whenIdle();

    // disconnect both
    for (const provider of ['notion', 'google-docs']) {
      expect((await fetch(`${base}/api/integrations/${provider}`, { method: 'DELETE', headers: { Cookie: ana.cookie } })).status).toBe(204);
    }

    const log = h.logLines.join('\n');
    expect(log).toContain('integration connected');
    expect(log).toContain('export job finished');
    expect(log).toContain('integration disconnected');
    const forbidden = [
      ...secrets,
      'notion-access-1',
      'google-access-1',
      'google-access-2',
      'google-refresh-1',
      'google-refresh-2',
      'notion-client-secret-xyz',
      'google-client-secret-xyz',
      TEST_KEY,
      SENTENCE,
      'Toplanti basligi XYZ',
      PARENT_RAW,
      PARENT,
      folderId,
      'Bearer',
    ];
    for (const value of forbidden) expect(log, value).not.toContain(value);
    // job lines carry ids, status and timing only
    const jobLines = h.logLines.map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => l.msg === 'export job finished');
    expect(jobLines).toHaveLength(3);
    for (const line of jobLines) {
      expect(Object.keys(line).sort()).toEqual(
        expect.arrayContaining(['component', 'destination', 'durationMs', 'jobId', 'level', 'msg', 'sessionId', 'status', 'time']),
      );
    }
    expect(jobLines.filter((l) => l.status === 'failed')).toEqual([expect.objectContaining({ errorCode: 'EXPORT_FAILED', httpStatus: 500 })]);
  });
});

describe('review fixes', () => {
  it('503 when the provider of a connected row is not configured any more', async () => {
    const { stt, ana, base } = await boot();
    const id = await meeting(stt, ana);
    await connect(base, 'notion', ana.cookie);
    await h.app.close();
    const dataDir = h.app.config.dataDir;
    // same database, key present, but the Notion credentials were removed
    const third = await startTestApp({ MOCK_MODE: 'true', DATA_DIR: dataDir, TOKEN_ENCRYPTION_KEY: TEST_KEY, OAUTH_REDIRECT_BASE_URL: 'http://localhost:8787' });
    try {
      const cookie = await login(third.url, 'ana@example.com');
      const res = await exportReq(third.url, id, 'notion', cookie);
      expect(res.status).toBe(503);
      const ctx = third.context.integrations;
      expect(ctx.provider('notion')).toBeNull();
      await expect(ctx.accessToken(ana.user.id, 'notion', { forceRefresh: true })).rejects.toMatchObject({ name: 'ProviderNotConfiguredError' });
    } finally {
      await third.close();
    }
  });

  it('an unexpected error is logged as {jobId, errName} only and fails the job retryable', async () => {
    const { stt, ana, base } = await boot();
    const id = await meeting(stt, ana);
    await connect(base, 'google-docs', ana.cookie);
    h.logLines.length = 0;
    const jobs = h.app.context.integrations.jobs as unknown as { options: { findSession: (id: string) => Promise<never> } };
    jobs.options.findSession = async () => {
      throw new TypeError('boom ' + SENTENCE);
    };
    const { jobId } = (await (await exportReq(base, id, 'google-docs', ana.cookie)).json()) as { jobId: string };
    const job = await finished(base, jobId, ana.cookie);
    expect(job.error).toMatchObject({ code: 'EXPORT_FAILED', retryable: true });
    const line = h.logLines.map((l) => JSON.parse(l) as Record<string, unknown>).find((l) => l.msg === 'export job failed unexpectedly')!;
    expect(line).toMatchObject({ level: 'error', jobId, errName: 'TypeError' });
    expect(h.logLines.join('\n')).not.toContain('boom');
    expect(h.logLines.join('\n')).not.toContain(SENTENCE);
  });

  it('the per-user Notion throttle is dropped once the user has no running job', async () => {
    const { stt, ana, base } = await boot();
    const id = await meeting(stt, ana);
    await connect(base, 'notion', ana.cookie);
    await exportReq(base, id, 'notion', ana.cookie, { parentPageId: PARENT });
    await h.app.context.integrations.jobs.whenIdle();
    expect(h.app.context.integrations.jobs.throttleCount).toBe(0);
  });
});
