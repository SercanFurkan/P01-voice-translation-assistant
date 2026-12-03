import { afterEach, describe, expect, it } from 'vitest';
import type { ApiErrorResponse, CreateShareDestinationResponse, ShareDestinationsResponse } from '@p01/shared';
import { decryptText } from '../src/integrations/crypto';
import { MAX_DESTINATIONS_PER_USER, maskUrl } from '../src/share/destinations';
import { post, signup } from './helpers/auth';
import { bootIntegrations, get, stopIntegrations, type IntegrationHarness } from './helpers/integrations';

let h: IntegrationHarness;
afterEach(async () => {
  if (h) await stopIntegrations(h);
});

const SLACK = 'https://hooks.slack.com/services/T000/B000/XXXXsecretXYZ9';
const HOOK = 'https://hooks.example.com/in/abcdef123456';

async function boot(env: Record<string, string> = {}, egress?: { allowInsecureLoopback: boolean }) {
  h = await bootIntegrations(env, undefined, egress ? { egress } : {});
  const ana = await signup(h.app.url, 'Ana', 'ana@example.com');
  const bob = await signup(h.app.url, 'Bob', 'bob@example.com');
  return { base: h.app.url, ana, bob };
}
const create = (base: string, cookie: string | undefined, body: unknown, headers: Record<string, string> = {}) =>
  post(`${base}/api/destinations`, body, { ...(cookie ? { Cookie: cookie } : {}), ...headers });
const valid = (over: Record<string, unknown> = {}) => ({ kind: 'webhook', name: 'Zapier', url: HOOK, events: ['notes.ready'], autoSend: true, ...over });
const errorOf = async (res: Response) => ((await res.json()) as ApiErrorResponse).error;

describe('POST /api/destinations', () => {
  it('201: a webhook gets a secret shown once; the URL is masked; the row holds only ciphertext', async () => {
    const { base, ana, bob } = await boot();
    const res = await create(base, ana.cookie, valid({ lang: 'en' }));
    expect(res.status).toBe(201);
    const body = (await res.json()) as CreateShareDestinationResponse;
    expect(body.secret).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
    expect(body.destination).toMatchObject({ kind: 'webhook', name: 'Zapier', maskedUrl: 'https://hooks.example.com/…3456', events: ['notes.ready'], lang: 'en', autoSend: true });
    expect(JSON.stringify(body)).not.toContain('abcdef123456');

    // the stored column is ciphertext bound to <userId>:destination:<id>
    const key = h.app.context.integrations.encryptionKey!;
    const db = (h.app.context.share as unknown as { options: { db: { prepare(sql: string): { get(...a: string[]): Record<string, unknown> | undefined } } } }).options.db;
    const stored = String(db.prepare('SELECT ciphertext FROM share_destinations WHERE id = ?').get(body.destination.id)!.ciphertext);
    expect(stored).not.toContain('abcdef123456');
    expect(stored).not.toContain(body.secret!);
    expect(decryptText(key, `${ana.user.id}:destination:${body.destination.id}`, stored)).toContain('abcdef123456');
    expect(decryptText(key, `${bob.user.id}:destination:${body.destination.id}`, stored)).toBeNull();
    expect(h.app.context.share.destinations!.target(ana.user.id, body.destination.id)).toMatchObject({ url: HOOK, secret: body.secret });
    expect(h.app.context.share.destinations!.target(bob.user.id, body.destination.id)).toBeNull();
  });

  it('a Slack destination has no secret and accepts only hooks.slack.com/services/…', async () => {
    const { base, ana } = await boot();
    const ok = await create(base, ana.cookie, valid({ kind: 'slack_webhook', url: SLACK, name: 'Team' }));
    expect(ok.status).toBe(201);
    const body = (await ok.json()) as CreateShareDestinationResponse;
    expect(body.secret).toBeUndefined();
    expect(body.destination.maskedUrl).toBe('https://hooks.slack.com/…XYZ9');
    for (const url of ['https://hooks.example.com/services/T/B/x', 'https://hooks.slack.com/other/T/B/x', 'https://hooks.slack.com.evil.example/services/T/B/x', 'https://evil.example/services/T/B/x']) {
      const res = await create(base, ana.cookie, valid({ kind: 'slack_webhook', url }));
      expect(res.status, url).toBe(400);
    }
  });

  it.each([
    ['not an object', []],
    ['unknown kind', valid({ kind: 'teams' })],
    ['empty name', valid({ name: '  ' })],
    ['name too long', valid({ name: 'x'.repeat(81) })],
    ['control char in name', valid({ name: 'a\nb' })],
    ['http url', valid({ url: 'http://hooks.example.com/x' })],
    ['userinfo', valid({ url: 'https://u:p@hooks.example.com/x' })],
    ['loopback', valid({ url: 'https://127.0.0.1/x' })],
    ['metadata', valid({ url: 'https://169.254.169.254/x' })],
    ['ipv6 loopback', valid({ url: 'https://[::1]/x' })],
    ['no events', valid({ events: [] })],
    ['unknown event', valid({ events: ['notes.deleted'] })],
    ['duplicate events', valid({ events: ['notes.ready', 'notes.ready'] })],
    ['bad lang', valid({ lang: 'xx' })],
    ['autoSend not boolean', valid({ autoSend: 'yes' })],
    ['url not a string', valid({ url: 5 })],
  ])('400 INVALID_MESSAGE: %s', async (_n, body) => {
    const { base, ana } = await boot();
    const res = await create(base, ana.cookie, body);
    expect(res.status).toBe(400);
    expect((await errorOf(res)).code).toBe('INVALID_MESSAGE');
  });

  it('error messages do not echo the URL', async () => {
    const { base, ana } = await boot();
    const res = await create(base, ana.cookie, valid({ url: 'http://secret-host.example/very-secret' }));
    expect(JSON.stringify(await res.json())).not.toMatch(/secret-host|very-secret/);
  });

  it('401 without a cookie, 403 for a foreign Origin, 503 when integrations are disabled', async () => {
    const { base, ana } = await boot();
    expect((await create(base, undefined, valid())).status).toBe(401);
    expect((await create(base, ana.cookie, valid(), { Origin: 'https://evil.example' })).status).toBe(403);
    await stopIntegrations(h);
    const off = await boot({ TOKEN_ENCRYPTION_KEY: '' });
    expect((await create(off.base, off.ana.cookie, valid())).status).toBe(503);
    expect((await get(`${off.base}/api/destinations`, off.ana.cookie)).status).toBe(503);
  });

  it('at most 10 destinations per user (409 INVALID_STATE); another user is not affected', async () => {
    const { base, ana, bob } = await boot();
    for (let i = 0; i < MAX_DESTINATIONS_PER_USER; i++) expect((await create(base, ana.cookie, valid({ name: `d${i}` }))).status).toBe(201);
    const eleventh = await create(base, ana.cookie, valid());
    expect(eleventh.status).toBe(409);
    expect((await errorOf(eleventh)).code).toBe('INVALID_STATE');
    expect((await create(base, bob.cookie, valid())).status).toBe(201);
  });

  it('with the loopback test option a plain http 127.0.0.1 destination is accepted (and is refused without it)', async () => {
    const { base, ana } = await boot();
    expect((await create(base, ana.cookie, valid({ url: 'http://127.0.0.1:9/hook' }))).status).toBe(201);
    await stopIntegrations(h);
    const strict = await boot({}, { allowInsecureLoopback: false });
    expect((await create(strict.base, strict.ana.cookie, valid({ url: 'http://127.0.0.1:9/hook' }))).status).toBe(400);
  });
});

describe('GET / DELETE /api/destinations', () => {
  it('lists masked destinations without URL or secret; never another user\'s', async () => {
    const { base, ana, bob } = await boot();
    const made = (await (await create(base, ana.cookie, valid())).json()) as CreateShareDestinationResponse;
    await create(base, ana.cookie, valid({ kind: 'slack_webhook', url: SLACK, name: 'Team' }));
    const text = await (await get(`${base}/api/destinations`, ana.cookie)).text();
    expect(text).not.toContain('abcdef123456');
    expect(text).not.toContain('XXXXsecretXYZ9');
    expect(text).not.toContain(made.secret!);
    expect(text).not.toMatch(/secret"|"url"/i);
    const list = JSON.parse(text) as ShareDestinationsResponse;
    expect(list.destinations.map((d) => d.name)).toEqual(['Zapier', 'Team']);
    expect(((await (await get(`${base}/api/destinations`, bob.cookie)).json()) as ShareDestinationsResponse).destinations).toEqual([]);
    expect((await get(`${base}/api/destinations`)).status).toBe(401);
  });

  it('DELETE: 204 and gone; another user\'s or unknown id → 404 with the same body; origin checked', async () => {
    const { base, ana, bob } = await boot();
    const made = (await (await create(base, ana.cookie, valid())).json()) as CreateShareDestinationResponse;
    const del = (id: string, cookie?: string, headers: Record<string, string> = {}) =>
      fetch(`${base}/api/destinations/${id}`, { method: 'DELETE', headers: { ...(cookie ? { Cookie: cookie } : {}), ...headers } });
    const other = await del(made.destination.id, bob.cookie);
    const unknown = await del('nope', ana.cookie);
    expect(other.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(await errorOf(other)).toEqual(await errorOf(unknown));
    expect((await del(made.destination.id)).status).toBe(401);
    expect((await del(made.destination.id, ana.cookie, { Origin: 'https://evil.example' })).status).toBe(403);
    expect((await del(made.destination.id, ana.cookie)).status).toBe(204);
    expect((await del(made.destination.id, ana.cookie)).status).toBe(404);
  });

  it('maskUrl keeps the host and the last 4 path characters only', () => {
    expect(maskUrl('https://a.example/p/q/abcdefgh?token=SECRET')).toBe('https://a.example/…efgh');
  });
});
