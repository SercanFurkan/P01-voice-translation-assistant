import { afterEach, describe, expect, it } from 'vitest';
import type { ApiErrorResponse, CreateShareDestinationResponse, ExportJob } from '@p01/shared';
import { signWebhook } from '../src/share/webhook';
import { post, signup, type Account } from './helpers/auth';
import { createFakeServices, FakeNotesGenerator, FakeNotesTranslator, fakeNotes } from './helpers/fake-services';
import { CapturingSink, FakeStt, tick } from './helpers/fakes';
import { FakeServer } from './helpers/fake-providers';
import { bootIntegrations, get, stopIntegrations, type IntegrationHarness } from './helpers/integrations';

let h: IntegrationHarness;
let hook: FakeServer;
afterEach(async () => {
  if (h) await stopIntegrations(h);
  if (hook) await hook.close();
});

const SENTENCE = 'Benzersiz toplanti cumlesi 98765';

async function boot(opts: { notesLanguages?: string[] } = {}) {
  const stt = new FakeStt();
  const notes = new FakeNotesGenerator();
  let n = 0;
  notes.impl = async (req) => fakeNotes({ sessionId: req.sessionId, language: req.language, title: 'Release planning', generatedAt: `2026-11-20T15:00:${String(++n).padStart(2, '0')}.000Z` });
  h = await bootIntegrations({ LIVE_NOTES: 'false', PUBLIC_BASE_URL: 'https://app.example.com' }, createFakeServices({ stt, notes, notesTranslator: new FakeNotesTranslator() }));
  hook = await new FakeServer().start();
  hook.on('POST', '/hook', { status: 200 }).on('POST', '/slack', { status: 200 });
  const ana = await signup(h.app.url, 'Ana', 'ana@example.com');
  const bob = await signup(h.app.url, 'Bob', 'bob@example.com');
  return { stt, notes, ana, bob, base: h.app.url, languages: opts.notesLanguages ?? ['tr'] };
}

const createDest = async (base: string, cookie: string, over: Record<string, unknown> = {}) =>
  (await (await post(`${base}/api/destinations`, { kind: 'webhook', name: 'Hook', url: `${hook.url}/hook`, events: ['notes.ready'], autoSend: false, ...over }, { Cookie: cookie })).json()) as CreateShareDestinationResponse;

async function meeting(stt: FakeStt, owner: Account | null, languages = ['tr'], end = true) {
  const session = await h.app.context.sessions.start(
    { sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['mic'], notesLanguages: languages as ('tr' | 'en')[] },
    new CapturingSink(),
    owner?.user.id ?? null,
  );
  stt.current.final(SENTENCE, 'tr', 0, 1000);
  await tick();
  if (end) {
    await session.end('user');
    await session.settled();
    await h.app.context.integrations.jobs.whenIdle();
  }
  return session;
}

const share = (base: string, id: string, cookie: string | undefined, body: unknown) => post(`${base}/api/sessions/${id}/share`, body, cookie ? { Cookie: cookie } : {});
const deliveries = () =>
  (h.app.context.share as unknown as { options: { db: { prepare(s: string): { all(): Array<Record<string, unknown>> } } } }).options.db.prepare('SELECT * FROM share_deliveries ORDER BY created_at, rowid').all();
const getJob = async (base: string, id: string, cookie: string) => (await (await get(`${base}/api/export-jobs/${id}`, cookie)).json()) as ExportJob;
const errorOf = async (res: Response) => ((await res.json()) as ApiErrorResponse).error;

describe('POST /api/sessions/:id/share (manual)', () => {
  it('delivers a signed webhook: 202, job done, delivery row records the final status', async () => {
    const { stt, ana, base } = await boot();
    const session = await meeting(stt, ana);
    const dest = await createDest(base, ana.cookie);
    const res = await share(base, session.id, ana.cookie, { destinationId: dest.destination.id });
    expect(res.status).toBe(202);
    const { jobId } = (await res.json()) as { jobId: string };
    await h.app.context.integrations.jobs.whenIdle();
    const job = await getJob(base, jobId, ana.cookie);
    expect(job).toMatchObject({ jobId, destination: 'webhook', status: 'done', sessionId: session.id });

    const req = hook.requests.find((r) => r.path === '/hook')!;
    const body = req.text();
    expect(req.headers['x-minuvo-signature']).toBe(signWebhook(dest.secret!, String(req.headers['x-minuvo-timestamp']), body));
    expect(JSON.parse(body)).toMatchObject({ event: 'notes.ready', sessionId: session.id, links: { session: `https://app.example.com/app/sessions/${session.id}` } });
    expect(JSON.parse(body).notes.language).toBe('tr');
    expect(deliveries()).toEqual([expect.objectContaining({ destination_id: dest.destination.id, job_id: jobId, status: 'done', http_status: 200, attempts: 1, trigger: 'manual' })]);
  });

  it('Slack: posts Block Kit JSON; a final 500 is recorded on the delivery and the job (retryable)', async () => {
    const { stt, ana, base } = await boot();
    const session = await meeting(stt, ana);
    const dest = await createDest(base, ana.cookie, { kind: 'slack_webhook', url: `${hook.url}/slack`, name: 'Team' });
    expect(dest.secret).toBeUndefined();
    hook.on('POST', '/slack', { status: 500 });
    const { jobId } = (await (await share(base, session.id, ana.cookie, { destinationId: dest.destination.id })).json()) as { jobId: string };
    await h.app.context.integrations.jobs.whenIdle();
    const sent = JSON.parse(hook.requests.find((r) => r.path === '/slack')!.text());
    expect(sent.blocks[0]).toMatchObject({ type: 'header' });
    expect(JSON.stringify(sent)).not.toContain(SENTENCE);
    expect(hook.count('POST', '/slack')).toBe(4);
    expect(h.sleeps).toEqual([1000, 5000, 30_000]);
    const job = await getJob(base, jobId, ana.cookie);
    expect(job).toMatchObject({ status: 'failed', error: { code: 'EXPORT_FAILED', retryable: true } });
    expect(job.error!.message).toContain('500');
    expect(deliveries()[0]).toMatchObject({ status: 'failed', http_status: 500, attempts: 4 });
  });

  it('a 400 from the destination fails the job without a retry (not retryable)', async () => {
    const { stt, ana, base } = await boot();
    const session = await meeting(stt, ana);
    const dest = await createDest(base, ana.cookie);
    hook.on('POST', '/hook', { status: 404 });
    const { jobId } = (await (await share(base, session.id, ana.cookie, { destinationId: dest.destination.id })).json()) as { jobId: string };
    await h.app.context.integrations.jobs.whenIdle();
    expect((await getJob(base, jobId, ana.cookie)).error).toMatchObject({ code: 'EXPORT_FAILED', retryable: false });
    expect(hook.count('POST', '/hook')).toBe(1);
  });

  it('validation: 400 / 404 / 409 / 401 / 403', async () => {
    const { stt, ana, bob, base } = await boot();
    const session = await meeting(stt, ana);
    const dest = await createDest(base, ana.cookie);
    expect((await share(base, session.id, undefined, { destinationId: dest.destination.id })).status).toBe(401);
    expect((await share(base, session.id, ana.cookie, {})).status).toBe(400);
    expect((await share(base, session.id, ana.cookie, { destinationId: 5 })).status).toBe(400);
    expect((await share(base, session.id, ana.cookie, { destinationId: 'nope' })).status).toBe(404);
    // another user's destination and another user's session look like "not found"
    const bobDest = await createDest(base, bob.cookie);
    expect((await share(base, session.id, ana.cookie, { destinationId: bobDest.destination.id })).status).toBe(404);
    expect((await share(base, session.id, bob.cookie, { destinationId: bobDest.destination.id })).status).toBe(404);
    expect((await post(`${base}/api/sessions/${session.id}/share`, { destinationId: dest.destination.id }, { Cookie: ana.cookie, Origin: 'https://evil.example' })).status).toBe(403);
    // notes not ready (live session)
    const live = await meeting(stt, ana, ['tr'], false);
    const res = await share(base, live.id, ana.cookie, { destinationId: dest.destination.id });
    expect(res.status).toBe(409);
    expect((await errorOf(res)).code).toBe('INVALID_STATE');
    expect(hook.count('POST', '/hook')).toBe(0);
  });

  it('the destination lang selects the notes variant', async () => {
    const { stt, ana, base } = await boot();
    const session = await meeting(stt, ana, ['tr', 'en']);
    const dest = await createDest(base, ana.cookie, { lang: 'en' });
    await share(base, session.id, ana.cookie, { destinationId: dest.destination.id });
    await h.app.context.integrations.jobs.whenIdle();
    expect(JSON.parse(hook.requests.find((r) => r.path === '/hook')!.text()).notes.language).toBe('en');
  });

  it('a destination whose ciphertext cannot be read fails the job (not retryable)', async () => {
    const { stt, ana, base } = await boot();
    const session = await meeting(stt, ana);
    const dest = await createDest(base, ana.cookie);
    const db = (h.app.context.share as unknown as { options: { db: { prepare(s: string): { run(...a: string[]): unknown } } } }).options.db;
    db.prepare('UPDATE share_destinations SET ciphertext = ? WHERE id = ?').run('v1.garbage', dest.destination.id);
    const { jobId } = (await (await share(base, session.id, ana.cookie, { destinationId: dest.destination.id })).json()) as { jobId: string };
    await h.app.context.integrations.jobs.whenIdle();
    expect((await getJob(base, jobId, ana.cookie)).error).toMatchObject({ code: 'EXPORT_FAILED', retryable: false });
    expect(hook.count('POST', '/hook')).toBe(0);
  });
});

describe('autoSend on the primary notes.ready', () => {
  it('fires exactly once per primary notes.ready, not for the translated variant', async () => {
    const { stt, ana, base } = await boot();
    const dest = await createDest(base, ana.cookie, { autoSend: true });
    await createDest(base, ana.cookie, { autoSend: false, name: 'manual only' });
    const session = await meeting(stt, ana, ['tr', 'en']);
    expect(hook.count('POST', '/hook')).toBe(1);
    expect(JSON.parse(hook.requests[0]!.text()).notes.language).toBe('tr');
    expect(deliveries()).toEqual([expect.objectContaining({ destination_id: dest.destination.id, session_id: session.id, trigger: 'auto', status: 'done' })]);
  });

  it('the same generatedAt announced again does not resend; regenerated notes send again', async () => {
    const { stt, ana, base } = await boot();
    await createDest(base, ana.cookie, { autoSend: true });
    const session = await meeting(stt, ana);
    expect(hook.count('POST', '/hook')).toBe(1);
    const view = (await h.app.context.sessions.find(session.id))!;
    h.app.context.share.onPrimaryNotesReady({ sessionId: session.id, ownerId: ana.user.id, notes: view.finalNotes[0]!, view: () => view });
    await h.app.context.integrations.jobs.whenIdle();
    expect(hook.count('POST', '/hook')).toBe(1);

    expect(await h.app.context.sessions.regenerateNotes(session.id)).toBeDefined();
    await h.app.context.sessions.get(session.id)!.settled();
    await h.app.context.integrations.jobs.whenIdle();
    expect(hook.count('POST', '/hook')).toBe(2);
    expect(deliveries()).toHaveLength(2);
  });

  it('anonymous sessions never send; another user\'s autoSend destinations are not used', async () => {
    const { stt, ana, bob, base } = await boot();
    await createDest(base, ana.cookie, { autoSend: true });
    await meeting(stt, null);
    await meeting(stt, bob);
    expect(hook.count('POST', '/hook')).toBe(0);
    expect(deliveries()).toEqual([]);
  });

  it('a destination with another lang than the primary is not auto-sent', async () => {
    const { stt, ana, base } = await boot();
    await createDest(base, ana.cookie, { autoSend: true, lang: 'en' });
    await meeting(stt, ana, ['tr', 'en']);
    expect(hook.count('POST', '/hook')).toBe(0);
  });

  it('a failing auto delivery does not disturb the session', async () => {
    const { stt, ana, base } = await boot();
    await createDest(base, ana.cookie, { autoSend: true });
    hook.on('POST', '/hook', { status: 503 });
    const session = await meeting(stt, ana);
    const view = (await h.app.context.sessions.find(session.id))!;
    expect(view.notes.variants[0]!.status).toBe('ready');
    expect(deliveries()[0]).toMatchObject({ status: 'failed', http_status: 503, attempts: 4 });
  });
});
