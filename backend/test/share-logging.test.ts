import { afterEach, describe, expect, it } from 'vitest';
import type { CreateShareDestinationResponse } from '@p01/shared';
import { post, signup, type Account } from './helpers/auth';
import { FakeSmtp } from './helpers/fake-smtp';
import { createFakeServices, FakeNotesGenerator, FakeNotesTranslator, fakeNotes } from './helpers/fake-services';
import { CapturingSink, FakeStt, tick } from './helpers/fakes';
import { FakeServer } from './helpers/fake-providers';
import { bootIntegrations, stopIntegrations, type IntegrationHarness } from './helpers/integrations';

let h: IntegrationHarness;
let hook: FakeServer;
let smtp: FakeSmtp;
afterEach(async () => {
  if (h) await stopIntegrations(h);
  await hook?.close();
  await smtp?.close();
});

const SENTENCE = 'Benzersiz toplanti cumlesi 98765';
const OVERVIEW = 'UNIQUE-OVERVIEW-5521 sentence from the notes';
const TITLE = 'UNIQUE-TITLE-7788';
const SMTP_USER = 'mailer-user-77';
const SMTP_PASS = 'sm7p-p4ssw0rd-X9';

describe('logging of sharing (§19.7), unscrubbed capturing logger', () => {
  it('email + Slack + webhook, success and failure: no recipient, URL, secret, signature, credential, subject, body or notes text', async () => {
    smtp = await new FakeSmtp().start();
    hook = await new FakeServer().start();
    hook.on('POST', '/hook-ok-4d7f2a', { status: 200 }).on('POST', '/slack-ok-91c3b8', { status: 200 }).on('POST', '/hook-bad-5e6a10', { status: 500 }).on('POST', '/slack-bad-2b9d44', { status: 404 });

    const stt = new FakeStt();
    const notes = new FakeNotesGenerator();
    notes.impl = async (req) => fakeNotes({ sessionId: req.sessionId, language: req.language, title: TITLE, overview: OVERVIEW });
    h = await bootIntegrations(
      { LIVE_NOTES: 'false', PUBLIC_BASE_URL: 'https://app.example.com', SMTP_URL: `smtp://${SMTP_USER}:${SMTP_PASS}@127.0.0.1:${smtp.port}`, EMAIL_FROM: 'Minuvo <notes@example.com>' },
      createFakeServices({ stt, notes, notesTranslator: new FakeNotesTranslator() }),
    );
    const base = h.app.url;
    const ana: Account = await signup(base, 'Ana Demir', 'ana.owner@example.com');

    const created: CreateShareDestinationResponse[] = [];
    const urls: string[] = [];
    for (const [kind, path, name, autoSend] of [
      ['webhook', '/hook-ok-4d7f2a', 'Zapier prod', true],
      ['slack_webhook', '/slack-ok-91c3b8', 'Team channel', true],
      ['webhook', '/hook-bad-5e6a10', 'Broken hook', false],
      ['slack_webhook', '/slack-bad-2b9d44', 'Broken slack', false],
    ] as const) {
      const url = `${hook.url}${path}`;
      urls.push(url, path.slice(1));
      const res = await post(`${base}/api/destinations`, { kind, name, url, events: ['notes.ready'], autoSend }, { Cookie: ana.cookie });
      expect(res.status).toBe(201);
      created.push((await res.json()) as CreateShareDestinationResponse);
    }
    const names = ['Zapier prod', 'Team channel', 'Broken hook', 'Broken slack'];
    const masked = created.map((c) => c.destination.maskedUrl);
    const secrets = created.map((c) => c.secret).filter((s): s is string => !!s);

    // the meeting ends: autoSend → webhook + Slack succeed
    const session = await h.app.context.sessions.start({ sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['mic'], notesLanguages: ['tr'] }, new CapturingSink(), ana.user.id);
    stt.current.final(SENTENCE, 'tr', 0, 1000);
    await tick();
    await session.end('user');
    await session.settled();
    await h.app.context.integrations.jobs.whenIdle();

    // manual shares to the broken destinations fail (500 retried, 404 final)
    for (const c of created.slice(2)) {
      expect((await post(`${base}/api/sessions/${session.id}/share`, { destinationId: c.destination.id }, { Cookie: ana.cookie })).status).toBe(202);
      await h.app.context.integrations.jobs.whenIdle();
    }

    // email: success, then SMTP auth failure, then a dropped connection
    const recipients = ['first.person@example.com', 'second.person@example.org'];
    const body = (extra: Record<string, unknown> = {}) => ({ to: recipients, lang: 'tr', include: ['notes', 'transcript'], message: 'UNIQUE-MESSAGE-3141', subject: 'UNIQUE-SUBJECT-2718', ...extra });
    expect((await post(`${base}/api/sessions/${session.id}/email`, body(), { Cookie: ana.cookie })).status).toBe(202);
    await h.app.context.integrations.jobs.whenIdle();
    smtp.mode = 'auth-535';
    expect((await post(`${base}/api/sessions/${session.id}/email`, body(), { Cookie: ana.cookie })).status).toBe(202);
    await h.app.context.integrations.jobs.whenIdle();
    smtp.mode = 'drop-after-ehlo';
    expect((await post(`${base}/api/sessions/${session.id}/email`, body(), { Cookie: ana.cookie })).status).toBe(202);
    await h.app.context.integrations.jobs.whenIdle();

    // a blocked destination and a deleted one are logged too
    const log = h.logLines.join('\n');
    const signatures = hook.requests.map((r) => String(r.headers['x-minuvo-signature'] ?? '')).filter(Boolean);
    expect(signatures.length).toBeGreaterThan(0);
    const forbidden = [
      ...recipients,
      'ana.owner@example.com',
      ...urls,
      ...masked,
      ...secrets,
      ...signatures,
      ...names,
      SMTP_USER,
      SMTP_PASS,
      `smtp://`,
      'UNIQUE-MESSAGE-3141',
      'UNIQUE-SUBJECT-2718',
      SENTENCE,
      OVERVIEW,
      TITLE,
      'Open in Minuvo',
      'Bearer',
    ];
    for (const value of forbidden) expect(log, value).not.toContain(value);

    // what IS logged: ids, counts, status codes, error names
    expect(log).toContain('share delivery attempt');
    expect(log).toContain('"statusCode":500');
    expect(log).toContain('"statusCode":404');
    expect(log).toContain('email send failed');
    expect(log).toContain('"smtpCode"');
    const jobLines = h.logLines.map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => l.msg === 'export job finished');
    expect(jobLines.map((l) => [l.destination, l.status])).toEqual([
      ['webhook', 'done'],
      ['slack_webhook', 'done'],
      ['webhook', 'failed'],
      ['slack_webhook', 'failed'],
      ['email', 'done'],
      ['email', 'failed'],
      ['email', 'failed'],
    ]);
  });
});
