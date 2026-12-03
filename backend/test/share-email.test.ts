import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import type { ApiErrorResponse, ExportJob } from '@p01/shared';
import { buildExportDocument } from '../src/export/doc-model';
import { renderEmail } from '../src/share/email/content';
import { recipientHasher } from '../src/share/email/limits';
import { classifySmtpError, EmailSendError, MockEmailSender } from '../src/share/email/sender';
import { isValidAddress, parseEmailRequest } from '../src/share/email/validate';
import { post, signup, type Account } from './helpers/auth';
import { FakeSmtp } from './helpers/fake-smtp';
import { createFakeServices, FakeNotesGenerator, FakeNotesTranslator, fakeNotes } from './helpers/fake-services';
import { CapturingSink, FakeStt, tick } from './helpers/fakes';
import { bootIntegrations, get, stopIntegrations, TEST_KEY, type IntegrationHarness } from './helpers/integrations';
import { READY_INFO, SAMPLE_NOTES_EN, SAMPLE_NOTES_TR, sampleView } from './helpers/sample';

const dir = new URL('./fixtures/share/', import.meta.url);
function golden(name: string, actual: string): void {
  const url = new URL(name, dir);
  if (process.env.UPDATE_GOLDEN === '1') {
    mkdirSync(dir, { recursive: true });
    writeFileSync(url, actual);
  }
  if (!existsSync(url)) throw new Error(`Missing golden file ${name}. Run with UPDATE_GOLDEN=1 to create it, then review it.`);
  expect(actual).toBe(readFileSync(url, 'utf8'));
}

describe('email validation (§19.3)', () => {
  const ok = (over: Record<string, unknown> = {}) => parseEmailRequest({ to: ['a@example.com'], lang: 'en', include: ['notes'], ...over });
  const bad = (over: Record<string, unknown>) => {
    const r = ok(over);
    expect(r.ok).toBe(false);
  };

  it.each(['plain', 'a@b', '@example.com', 'a@@example.com', 'a b@example.com', 'a@exa mple.com', 'a@example..com', '.a@example.com', 'a.@example.com', 'a..b@example.com',
    'a@-example.com', 'a@example-.com', 'a@example.c_m', 'a@123', 'a@1.2.3.4', 'Ana <a@example.com>', '"a"@example.com', 'a,b@example.com', 'a;b@example.com',
    'a@example.com\r\nBcc: x@example.com', 'a\u0000@example.com', 'ğ@example.com', `${'a'.repeat(65)}@example.com`, `a@${'b'.repeat(64)}.com`, `${'a'.repeat(250)}@example.com`])(
    'rejects the address %j',
    (address) => {
      expect(isValidAddress(address.toLowerCase())).toBe(false);
      bad({ to: [address] });
    },
  );

  it('accepts ordinary addresses', () => {
    for (const a of ['ana@example.com', 'a.b+tag@sub.example.co.uk', "o'neil@example.org", 'x_y-z@exa-mple.io']) expect(isValidAddress(a)).toBe(true);
  });

  it('rejects an empty or oversized list and non-string entries; 21 distinct addresses fail, 20 pass', () => {
    bad({ to: [] });
    bad({ to: 'a@example.com' });
    bad({ to: [5] });
    bad({ to: Array.from({ length: 21 }, (_, i) => `u${i}@example.com`) });
    bad({ to: Array.from({ length: 101 }, () => 'a@example.com') });
    expect(ok({ to: Array.from({ length: 20 }, (_, i) => `u${i}@example.com`) }).ok).toBe(true);
  });

  it('trims, lower-cases and collapses duplicates (first occurrence order)', () => {
    const r = ok({ to: [' Ana@Example.com ', 'bob@example.com', 'ANA@example.com'] });
    expect(r).toMatchObject({ ok: true, value: { to: ['ana@example.com', 'bob@example.com'] } });
    // 25 raw entries that collapse to 2 are fine
    expect(ok({ to: [...Array.from({ length: 24 }, () => 'a@example.com'), 'b@example.com'] })).toMatchObject({ ok: true, value: { to: ['a@example.com', 'b@example.com'] } });
  });

  it.each(['line1\r\nBcc: evil@example.com', 'a\nb', 'a\rb', 'tab\there', 'nul\u0000x', 'sep x', 'sep x', 'del\u007fx'])('rejects control characters in message and subject (%j)', (text) => {
    bad({ message: text });
    bad({ subject: text });
  });

  it('enforces the length limits and the other field rules', () => {
    expect(ok({ message: 'x'.repeat(1000), subject: 'y'.repeat(200) }).ok).toBe(true);
    bad({ message: 'x'.repeat(1001) });
    bad({ subject: 'y'.repeat(201) });
    bad({ message: 5 });
    bad({ lang: 'xx' });
    bad({ lang: undefined });
    bad({ include: [] });
    bad({ include: ['notes', 'notes'] });
    bad({ include: ['pdf'] });
    bad({ attachPdf: 'yes' });
    expect(parseEmailRequest([]).ok).toBe(false);
    expect(ok({ include: ['transcript', 'notes'] })).toMatchObject({ value: { include: ['notes', 'transcript'] } });
    expect(ok({ message: '   ' })).not.toHaveProperty('value.message');
  });
});

describe('email content (goldens)', () => {
  const view = () => sampleView({ notes: structuredClone(READY_INFO), finalNotes: [SAMPLE_NOTES_TR, SAMPLE_NOTES_EN], consent: { noticeVersion: '2026-11-1', method: 'user_confirmed', confirmedAt: '2026-11-20T14:00:00.000Z', userId: 'u', recordedAt: '2026-11-20T14:03:00.000Z' } });
  const render = (lang: 'tr' | 'en', over: Record<string, unknown> = {}) => {
    const v = view();
    return renderEmail({
      doc: buildExportDocument(v, { lang, include: ['notes'], timeZone: 'UTC' }),
      lang,
      ownerName: 'Ana <Demir>',
      noticeVersion: '2026-11-1',
      reportUrl: 'https://app.example.com/report-misuse',
      attachmentNames: [`notes-${lang}.md`],
      ...over,
    });
  };

  it('English: subject, HTML and text match the goldens', () => {
    const c = render('en', { message: 'Please check the action items & reply.' });
    expect(c.subject).toBe('Meeting notes: Release planning');
    golden('email-en.html', c.html);
    golden('email-en.txt', c.text);
  });

  it('Turkish: localised subject, labels and footer match the goldens', () => {
    const c = render('tr');
    expect(c.subject).toBe('Toplantı notları: Sürüm planlaması');
    golden('email-tr.html', c.html);
    golden('email-tr.txt', c.text);
  });

  it('footer: owner name (escaped), consent version or "none recorded", misuse link; no images or scripts', () => {
    const c = render('en', { noticeVersion: null });
    expect(c.text).toContain('Sent by Ana <Demir> using Minuvo');
    expect(c.text).toContain('Recording notice version: none recorded');
    expect(c.text).toContain('Report misuse: https://app.example.com/report-misuse');
    expect(c.html).toContain('Sent by Ana &lt;Demir&gt; using Minuvo');
    expect(c.html).toContain('<a href="https://app.example.com/report-misuse">Report misuse</a>');
    expect(c.html).not.toMatch(/<img|<script|<link|src=|url\(/i);
  });

  it('an explicit subject overrides the default; message HTML is escaped', () => {
    const c = render('en', { subject: 'My subject', message: '<b>hi</b>' });
    expect(c.subject).toBe('My subject');
    expect(c.html).toContain('&lt;b&gt;hi&lt;/b&gt;');
    expect(c.html).not.toContain('<b>hi</b>');
  });

  it('a transcript-only mail says so and carries no notes sections', () => {
    const v = view();
    const c = renderEmail({ doc: buildExportDocument(v, { lang: 'en', include: [], timeZone: 'UTC' }), lang: 'en', ownerName: 'Ana', noticeVersion: null, reportUrl: 'https://x/r', attachmentNames: ['transcript-en.md'] });
    expect(c.text).toContain('The meeting transcript is attached.');
    expect(c.text).not.toContain('OVERVIEW');
    expect(c.text).not.toContain('Hello, good morning');
  });
});

describe('send errors', () => {
  it.each([
    [{ code: 'EAUTH', responseCode: 535 }, false],
    [{ code: 'EENVELOPE', responseCode: 550 }, false],
    [{ code: 'EMESSAGE', responseCode: 554 }, false],
    [{ code: 'EENVELOPE', responseCode: 451 }, true],
    [{ code: 'ECONNECTION' }, true],
    [{ code: 'ETIMEDOUT' }, true],
    [{ code: 'ESOCKET' }, true],
    [new Error('boom'), true],
  ])('classifies %j → retryable %s, never keeping the original text', (err, retryable) => {
    const c = classifySmtpError(err);
    expect(c).toBeInstanceOf(EmailSendError);
    expect(c.retryable).toBe(retryable);
    expect(c.message).toBe('Email could not be sent.');
  });
});

// ---------------------------------------------------------------------------------------------------------------

let h: IntegrationHarness;
let smtp: FakeSmtp | null = null;
afterEach(async () => {
  if (h) await stopIntegrations(h);
  if (smtp) await smtp.close();
  smtp = null;
});

const SENTENCE = 'Benzersiz toplanti cumlesi 98765';

async function boot(env: Record<string, string> = {}, mail: MockEmailSender | null = new MockEmailSender(), pdf = false) {
  const stt = new FakeStt();
  const notes = new FakeNotesGenerator();
  notes.impl = async (req) => fakeNotes({ sessionId: req.sessionId, language: req.language, title: 'Release planning' });
  h = await bootIntegrations(
    { LIVE_NOTES: 'false', PUBLIC_BASE_URL: 'https://app.example.com', ...env },
    createFakeServices({ stt, notes, notesTranslator: new FakeNotesTranslator() }),
    { ...(mail ? { emailSender: mail } : {}), ...(pdf ? { pdfRenderer: { render: async () => Buffer.from('%PDF-fake') } } : {}) },
  );
  const ana = await signup(h.app.url, 'Ana Demir', 'ana@example.com');
  const bob = await signup(h.app.url, 'Bob', 'bob@example.com');
  return { stt, ana, bob, base: h.app.url, mail };
}

async function meeting(stt: FakeStt, owner: Account | null, end = true) {
  const session = await h.app.context.sessions.start(
    { sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['mic'], notesLanguages: ['tr', 'en'] },
    new CapturingSink(),
    owner?.user.id ?? null,
    { noticeVersion: '2026-11-1', method: 'user_confirmed', confirmedAt: '2026-11-20T14:00:00.000Z', userId: owner?.user.id ?? null, recordedAt: '2026-11-20T14:03:00.000Z' },
  );
  stt.current.final(SENTENCE, 'tr', 0, 1000);
  await tick();
  if (end) {
    await session.end('user');
    await session.settled();
  }
  return session;
}

const email = (base: string, id: string, cookie: string | undefined, body: unknown, headers: Record<string, string> = {}) =>
  post(`${base}/api/sessions/${id}/email`, body, { ...(cookie ? { Cookie: cookie } : {}), ...headers });
const req = (over: Record<string, unknown> = {}) => ({ to: ['Team@Example.com', 'lead@example.com'], lang: 'tr', include: ['notes'], ...over });
const errorOf = async (res: Response) => ((await res.json()) as ApiErrorResponse).error;
const jobOf = async (base: string, id: string, cookie: string) => (await (await get(`${base}/api/export-jobs/${id}`, cookie)).json()) as ExportJob;
const sendAndWait = async (base: string, id: string, cookie: string, body: unknown) => {
  const res = await email(base, id, cookie, body);
  expect(res.status).toBe(202);
  const { jobId } = (await res.json()) as { jobId: string };
  await h.app.context.integrations.jobs.whenIdle();
  return jobOf(base, jobId, cookie);
};
const sendLog = () =>
  (h.app.context.share as unknown as { options: { db: { prepare(s: string): { all(): Array<Record<string, unknown>> } } } }).options.db.prepare('SELECT * FROM email_sends ORDER BY created_at, rowid').all();

describe('POST /api/sessions/:id/email', () => {
  it('202 → job done; the mock got a localised mail with notes attached byte-identical to /notes?format=md', async () => {
    const { stt, ana, base, mail } = await boot();
    const session = await meeting(stt, ana);
    const job = await sendAndWait(base, session.id, ana.cookie, req({ message: 'Merhaba ekip' }));
    expect(job).toMatchObject({ destination: 'email', status: 'done', sessionId: session.id });
    expect(job.url).toBeUndefined();
    expect(mail!.sent).toHaveLength(1);
    const m = mail!.sent[0]!;
    expect(m.to).toEqual(['team@example.com', 'lead@example.com']);
    expect(m.from).toBe('Minuvo <notes@localhost>');
    expect(m.subject).toBe('Toplantı notları: Release planning');
    expect(m.html).toContain('Merhaba ekip');
    expect(m.html).toContain('Ana Demir tarafından Minuvo ile gönderildi');
    expect(m.text).toContain('Kayıt bildirimi sürümü: 2026-11-1');
    expect(m.text).toContain('https://app.example.com/report-misuse');
    expect(m.attachments.map((a) => a.filename)).toEqual(['notes-tr.md']);
    const md = await (await get(`${base}/api/sessions/${session.id}/notes?format=md&lang=tr`, ana.cookie)).text();
    expect(m.attachments[0]!.content.equals(Buffer.from(md, 'utf8'))).toBe(true);
  });

  it('English subject; the transcript is attached only when requested; the PDF only with attachPdf', async () => {
    const { stt, ana, base, mail } = await boot({}, new MockEmailSender(), true);
    const session = await meeting(stt, ana);
    await sendAndWait(base, session.id, ana.cookie, req({ lang: 'en' }));
    expect(mail!.sent[0]!.subject).toBe('Meeting notes: [en] Release planning');
    expect(mail!.sent[0]!.attachments.map((a) => a.filename)).toEqual(['notes-en.md']);
    expect(mail!.sent[0]!.attachments.some((a) => a.content.toString().includes(SENTENCE))).toBe(false);

    await sendAndWait(base, session.id, ana.cookie, req({ lang: 'tr', include: ['notes', 'transcript'] }));
    expect(mail!.sent[1]!.attachments.map((a) => a.filename)).toEqual(['notes-tr.md', 'transcript-tr.md']);
    expect(mail!.sent[1]!.attachments[1]!.content.toString()).toContain(SENTENCE);
    expect(mail!.sent[1]!.html).not.toContain(SENTENCE);

    await sendAndWait(base, session.id, ana.cookie, req({ include: ['transcript'], attachPdf: true }));
    const third = mail!.sent[2]!;
    expect(third.attachments.map((a) => a.filename)).toEqual([expect.stringMatching(/^transcript-tr\.md$/), expect.stringMatching(/^meeting-.*-tr\.pdf$/)]);
    expect(third.attachments[1]!.content.toString()).toBe('%PDF-fake');
    expect(third.attachments[1]!.contentType).toBe('application/pdf');
  });

  it('validation answers 400 and sends nothing; header injection is rejected', async () => {
    const { stt, ana, base, mail } = await boot();
    const session = await meeting(stt, ana);
    for (const body of [req({ to: ['not-an-address'] }), req({ to: Array.from({ length: 21 }, (_, i) => `u${i}@example.com`) }), req({ message: 'a\r\nBcc: x@example.com' }), req({ subject: 'a\r\nBcc: x@example.com' }), req({ lang: 'de' }), req({ include: [] }), []]) {
      const res = await email(base, session.id, ana.cookie, body);
      expect(res.status).toBe(400);
      expect((await errorOf(res)).code).toBe('INVALID_MESSAGE');
    }
    expect(mail!.sent).toHaveLength(0);
    expect(sendLog()).toEqual([]);
  });

  it('401 / 403 / 404 / 409', async () => {
    const { stt, ana, bob, base } = await boot();
    const session = await meeting(stt, ana);
    expect((await email(base, session.id, undefined, req())).status).toBe(401);
    expect((await email(base, session.id, ana.cookie, req(), { Origin: 'https://evil.example' })).status).toBe(403);
    expect((await email(base, session.id, bob.cookie, req())).status).toBe(404);
    expect((await email(base, '00000000-0000-4000-8000-000000000000', ana.cookie, req())).status).toBe(404);
    const live = await meeting(stt, ana, false);
    const res = await email(base, live.id, ana.cookie, req());
    expect(res.status).toBe(409);
    expect((await errorOf(res)).code).toBe('INVALID_STATE');
    expect((await email(base, live.id, ana.cookie, req({ include: ['transcript'] }))).status).toBe(202);
  });

  it('503 when email is not configured (no SMTP_URL and no injected sender)', async () => {
    const { stt, ana, base } = await boot({}, null);
    const session = await meeting(stt, ana);
    const res = await email(base, session.id, ana.cookie, req());
    expect(res.status).toBe(503);
    expect(await errorOf(res)).toEqual({ code: 'INTERNAL_ERROR', message: 'Email is not configured on this server.', retryable: false });
  });
});

describe('email limits (fake clock)', () => {
  const sendN = async (base: string, session: { id: string }, ana: Account, n: number, to = (i: number) => `r${i}@example.com`) => {
    const statuses: number[] = [];
    for (let i = 0; i < n; i++) {
      const res = await email(base, session.id, ana.cookie, req({ to: [to(i)] }));
      statuses.push(res.status);
      await h.app.context.integrations.jobs.whenIdle();
    }
    return statuses;
  };

  it('at most 3 sends per session (all users), not retryable, no Retry-After', async () => {
    const { stt, ana, base } = await boot();
    const session = await meeting(stt, ana);
    expect(await sendN(base, session, ana, 3)).toEqual([202, 202, 202]);
    const res = await email(base, session.id, ana.cookie, req());
    expect(res.status).toBe(429);
    expect(await errorOf(res)).toMatchObject({ code: 'RATE_LIMITED', retryable: false });
    expect(res.headers.get('retry-after')).toBeNull();
  });

  it('per user per hour: the 11th answers 429 with retryAfterMs and Retry-After; allowed again after the window', async () => {
    const { stt, ana, base } = await boot({ EMAIL_RATE_LIMIT_PER_HOUR: '10' });
    const sessions = [await meeting(stt, ana), await meeting(stt, ana), await meeting(stt, ana), await meeting(stt, ana)];
    let sent = 0;
    for (const s of sessions) for (let i = 0; i < 3 && sent < 10; i++, sent++) expect((await email(base, s.id, ana.cookie, req())).status).toBe(202);
    await h.app.context.integrations.jobs.whenIdle();
    h.clock.now += 20 * 60_000;
    const res = await email(base, sessions[3]!.id, ana.cookie, req());
    expect(res.status).toBe(429);
    const error = await errorOf(res);
    expect(error).toMatchObject({ code: 'RATE_LIMITED', retryable: true, retryAfterMs: 40 * 60_000 });
    expect(res.headers.get('retry-after')).toBe(String(40 * 60));
    h.clock.now += 40 * 60_000 + 1;
    expect((await email(base, sessions[3]!.id, ana.cookie, req())).status).toBe(202);
  });

  it('per user per day (default 50, configurable): counts across hours; another user is unaffected', async () => {
    const { stt, ana, bob, base } = await boot({ EMAIL_RATE_LIMIT_PER_HOUR: '100', EMAIL_RATE_LIMIT_PER_DAY: '4' });
    const a = [await meeting(stt, ana), await meeting(stt, ana)];
    for (const s of a) for (let i = 0; i < 2; i++) {
      expect((await email(base, s.id, ana.cookie, req())).status).toBe(202);
      h.clock.now += 3 * 3_600_000; // each send is in another hour window
    }
    await h.app.context.integrations.jobs.whenIdle();
    const extra = await meeting(stt, ana);
    const res = await email(base, extra.id, ana.cookie, req());
    expect(res.status).toBe(429);
    const error = await errorOf(res);
    expect(error.message).toContain('per day');
    expect(error.retryAfterMs).toBeGreaterThan(0);
    const bobs = await meeting(stt, bob);
    expect((await email(base, bobs.id, bob.cookie, req())).status).toBe(202);
    h.clock.now += 24 * 3_600_000;
    expect((await email(base, extra.id, ana.cookie, req())).status).toBe(202);
  });

  it('failed sends do not use up the limits', async () => {
    const mail = new MockEmailSender();
    mail.failWith = new EmailSendError(true, 'ECONNECTION');
    const { stt, ana, base } = await boot({ EMAIL_RATE_LIMIT_PER_HOUR: '1' }, mail);
    const session = await meeting(stt, ana);
    expect(await sendN(base, session, ana, 3)).toEqual([202, 202, 202]);
    mail.failWith = null;
    expect((await email(base, session.id, ana.cookie, req())).status).toBe(202);
    await h.app.context.integrations.jobs.whenIdle();
    expect((await email(base, session.id, ana.cookie, req())).status).toBe(429);
  });

  it('the send log holds only HMAC hashes of the recipients, the count and the status', async () => {
    const { stt, ana, base } = await boot();
    const session = await meeting(stt, ana);
    await sendAndWait(base, session.id, ana.cookie, req({ message: 'secret message text', subject: 'secret subject' }));
    const rows = sendLog();
    expect(rows).toHaveLength(1);
    const raw = JSON.stringify(rows);
    expect(raw).not.toMatch(/team@|lead@|example\.com|secret message|secret subject|Release planning/i);
    const hash = recipientHasher(Buffer.from(TEST_KEY, 'base64'));
    expect(JSON.parse(String(rows[0]!.recipient_hashes))).toEqual([hash('team@example.com'), hash('lead@example.com')]);
    expect(rows[0]).toMatchObject({ recipient_count: 2, status: 'sent', session_id: session.id });
    expect(rows[0]!.job_id).toEqual(expect.any(String));
    expect(hash('A@B.co')).toBe(hash('a@b.co'));
  });
});

describe('SMTP failures (fake SMTP server, credentials in SMTP_URL)', () => {
  const PASS = 'sm7p-p4ssw0rd-X9';
  const USER = 'mailer-user-77';
  const bootSmtp = async () => {
    smtp = await new FakeSmtp().start();
    const env = { SMTP_URL: `smtp://${USER}:${PASS}@127.0.0.1:${smtp.port}`, EMAIL_FROM: 'Minuvo <notes@example.com>' };
    return boot(env, null);
  };
  const check = async (job: ExportJob, retryable: boolean) => {
    expect(job).toMatchObject({ status: 'failed', error: { code: 'EXPORT_FAILED', message: 'Email could not be sent.', retryable } });
    const everything = JSON.stringify(job) + h.logLines.filter((l) => !l.includes('server listening')).join('\n');
    for (const secret of [PASS, USER, '127.0.0.1', String(smtp!.port), 'team@example.com', 'lead@example.com', 'Authentication', 'smtp://']) expect(everything, secret).not.toContain(secret);
  };

  it('delivers through real SMTP (AUTH, MIME, attachments) and records the mail', async () => {
    const { stt, ana, base } = await bootSmtp();
    const session = await meeting(stt, ana);
    const job = await sendAndWait(base, session.id, ana.cookie, req({ include: ['notes', 'transcript'] }));
    expect(job.status).toBe('done');
    expect(smtp!.mails).toHaveLength(1);
    const mail = smtp!.mails[0]!;
    expect(mail.user).toBe(USER);
    expect(mail.to.join(' ')).toMatch(/team@example\.com/);
    expect(mail.data).toMatch(/multipart\/mixed/);
    expect(mail.data).toMatch(/filename="?notes-tr\.md/);
    expect(mail.data).toMatch(/filename="?transcript-tr\.md/);
  });

  it('535 authentication failure → failed, not retryable, no credentials anywhere', async () => {
    const { stt, ana, base } = await bootSmtp();
    smtp!.mode = 'auth-535';
    const session = await meeting(stt, ana);
    await check(await sendAndWait(base, session.id, ana.cookie, req()), false);
    expect(sendLog()[0]!.status).toBe('failed');
  });

  it('a dropped connection → failed, retryable', async () => {
    const { stt, ana, base } = await bootSmtp();
    smtp!.mode = 'drop-after-ehlo';
    const session = await meeting(stt, ana);
    await check(await sendAndWait(base, session.id, ana.cookie, req()), true);
  });

  it('a 451 reply → retryable; a 550 reply → not retryable', async () => {
    const { stt, ana, base } = await bootSmtp();
    const session = await meeting(stt, ana);
    smtp!.mode = 'rcpt-451';
    await check(await sendAndWait(base, session.id, ana.cookie, req({ to: ['team@example.com'] })), true);
    smtp!.mode = 'rcpt-550';
    await check(await sendAndWait(base, session.id, ana.cookie, req({ to: ['lead@example.com'] })), false);
  });

  it('an unreachable SMTP server → failed, retryable', async () => {
    const { stt, ana, base } = await bootSmtp();
    await smtp!.close();
    const session = await meeting(stt, ana);
    await check(await sendAndWait(base, session.id, ana.cookie, req()), true);
    smtp = null;
  });
});
