import { afterEach, describe, expect, it } from 'vitest';
import { createSpeechServices } from '@p01/speech';
import type { ConsentNoticeResponse, ErrorMessage, SessionInfoResponse } from '@p01/shared';
import type { RunningApp } from '../src/app';
import { parseConfig } from '../src/config';
import { ACCEPTED_NOTICE_VERSIONS, NOTICE_VERSION, isValidConsent, noticeFor } from '../src/consent/notices';
import { parseClientMessage } from '../src/ws/guards';
import { startTestApp } from './helpers/app';
import { signup } from './helpers/auth';
import { TestClient, startMessage } from './helpers/ws-client';

const apps: RunningApp[] = [];
const clients: TestClient[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  for (const a of apps.splice(0)) await a.close();
});

async function boot(env: Record<string, string> = {}) {
  const full = { MOCK_MODE: 'true', ...env };
  const app = await startTestApp(full, createSpeechServices(full));
  apps.push(app);
  return app;
}

const validConsent = () => ({ noticeVersion: NOTICE_VERSION, method: 'user_confirmed', confirmedAt: new Date().toISOString() });
const withConsent = (consent: unknown) =>
  startMessage({ config: { sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['tab'], ...(consent === undefined ? {} : { consent }) } });

describe('notices', () => {
  it('has a versioned tr and en text; other languages fall back to en', () => {
    expect(ACCEPTED_NOTICE_VERSIONS).toContain(NOTICE_VERSION);
    expect(noticeFor('tr')).toMatchObject({ version: NOTICE_VERSION, language: 'tr' });
    // Truthful about the temporary audio of the speaker pass (ARCHITECTURE §17.13); the previous version stays accepted.
    expect(noticeFor('tr').text).toContain('geçici olarak tutulur, sonra silinir');
    expect(noticeFor('en').text).toContain('Audio is kept temporarily until the meeting notes are ready, then deleted.');
    expect(ACCEPTED_NOTICE_VERSIONS).toContain('2026-12-02.1');
    expect(noticeFor('tr').text).toMatch(/Minuvo/);
    expect(noticeFor('de')).toEqual(noticeFor('en'));
    expect(noticeFor('xx').language).toBe('en');
  });

  it('validates consent shape, method, version and time', () => {
    const now = Date.now();
    expect(isValidConsent(validConsent(), now)).toBe(true);
    expect(isValidConsent({ ...validConsent(), method: 'bot_announced' }, now)).toBe(true);
    expect(isValidConsent({ ...validConsent(), noticeVersion: 'old' }, now)).toBe(false);
    expect(isValidConsent({ ...validConsent(), method: 'nod' }, now)).toBe(false);
    expect(isValidConsent({ ...validConsent(), confirmedAt: 'yesterday' }, now)).toBe(false);
    expect(isValidConsent({ ...validConsent(), confirmedAt: new Date(now - 3 * 86_400_000).toISOString() }, now)).toBe(false);
    expect(isValidConsent(null, now)).toBe(false);
  });

  it('GET /api/consent/notice', async () => {
    const app = await boot();
    const body = (await (await fetch(`${app.url}/api/consent/notice?lang=tr`)).json()) as ConsentNoticeResponse;
    expect(body).toEqual(noticeFor('tr'));
  });
});

describe('REQUIRE_CONSENT', () => {
  it('defaults to false on loopback and true on other hosts', () => {
    expect(parseConfig({}).requireConsent).toBe(false);
    expect(parseConfig({ HOST: 'localhost' }).requireConsent).toBe(false);
    expect(parseConfig({ HOST: '0.0.0.0' }).requireConsent).toBe(true);
    expect(parseConfig({ HOST: '0.0.0.0', REQUIRE_CONSENT: 'false' }).requireConsent).toBe(false);
  });

  it('guards keep a valid consent and drop an invalid one', () => {
    const ok = parseClientMessage(JSON.stringify(withConsent(validConsent())));
    expect(ok.ok && ok.message.type === 'session.start' && ok.message.config.consent?.method).toBe('user_confirmed');
    const bad = parseClientMessage(JSON.stringify(withConsent({ noticeVersion: 'x' })));
    expect(bad.ok && bad.message.type === 'session.start' && bad.message.config.consent).toBeUndefined();
  });

  it.each([
    ['missing', undefined],
    ['invalid', { noticeVersion: 'nope', method: 'user_confirmed', confirmedAt: new Date().toISOString() }],
  ])('true + %s consent → fatal CONSENT_REQUIRED, no session', async (_label, consent) => {
    const app = await boot({ REQUIRE_CONSENT: 'true' });
    const c = await TestClient.connect(app.url);
    clients.push(c);
    c.send(withConsent(consent));
    const err = (await c.waitFor('error', (m) => m.fatal)) as ErrorMessage;
    expect(err.error.code).toBe('CONSENT_REQUIRED');
    expect(app.context.sessions.runningCount()).toBe(0);
  });

  it('true + valid consent → started; the record (who, when, version, method) is in GET /api/sessions/:id', async () => {
    const app = await boot({ REQUIRE_CONSENT: 'true' });
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    const c = await TestClient.connect(app.url, { headers: { cookie: ana.cookie } });
    clients.push(c);
    const consent = validConsent();
    c.send(withConsent(consent));
    const started = await c.waitFor('session.started');
    const info = (await (await fetch(`${app.url}/api/sessions/${started.sessionId}`, { headers: { cookie: ana.cookie } })).json()) as SessionInfoResponse;
    expect(info.consent).toMatchObject({ ...consent, userId: ana.user.id });
    expect(Number.isNaN(Date.parse(info.consent!.recordedAt))).toBe(false);
  });

  it('false → a session without consent is accepted and shows consent: null', async () => {
    const app = await boot({ REQUIRE_CONSENT: 'false' });
    const c = await TestClient.connect(app.url);
    clients.push(c);
    c.send(withConsent(undefined));
    const started = await c.waitFor('session.started');
    const info = (await (await fetch(`${app.url}/api/sessions/${started.sessionId}`)).json()) as SessionInfoResponse;
    expect(info.consent).toBeNull();
  });
});
