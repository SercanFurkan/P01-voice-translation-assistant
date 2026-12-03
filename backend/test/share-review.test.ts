import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { CreateShareDestinationResponse, ExportJob } from '@p01/shared';
import { EgressClient, EgressError, isBlockedAddress, pinnedLookup } from '../src/share/egress';
import { renderEmail } from '../src/share/email/content';
import { MockEmailSender, SmtpEmailSender, smtpTransportOptions } from '../src/share/email/sender';
import { buildSlackMessage, SLACK_SECTION_MAX, truncateEscaped } from '../src/share/slack';
import { buildExportDocument } from '../src/export/doc-model';
import { post, signup, type Account } from './helpers/auth';
import { FakeSmtp } from './helpers/fake-smtp';
import { createFakeServices, FakeNotesGenerator, FakeNotesTranslator, fakeNotes } from './helpers/fake-services';
import { CapturingSink, FakeStt, tick } from './helpers/fakes';
import { FakeServer } from './helpers/fake-providers';
import { bootIntegrations, get, stopIntegrations, type IntegrationHarness } from './helpers/integrations';
import { SAMPLE_NOTES_EN, READY_INFO, sampleView } from './helpers/sample';

let h: IntegrationHarness;
let hook: FakeServer;
let smtp: FakeSmtp | null = null;
afterEach(async () => {
  if (h) await stopIntegrations(h);
  if (hook) await hook.close();
  if (smtp) await smtp.close();
  smtp = null;
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (cond: () => boolean) => {
  for (let i = 0; i < 400 && !cond(); i++) await sleep(5);
  expect(cond()).toBe(true);
};

async function boot() {
  const stt = new FakeStt();
  const notes = new FakeNotesGenerator();
  let n = 0;
  notes.impl = async (req) => fakeNotes({ sessionId: req.sessionId, language: req.language, generatedAt: `2026-11-20T15:00:${String(++n).padStart(2, '0')}.000Z` });
  h = await bootIntegrations({ LIVE_NOTES: 'false' }, createFakeServices({ stt, notes, notesTranslator: new FakeNotesTranslator() }), { emailSender: new MockEmailSender() });
  hook = await new FakeServer().start();
  const ana = await signup(h.app.url, 'Ana', 'ana@example.com');
  const bob = await signup(h.app.url, 'Bob', 'bob@example.com');
  return { stt, ana, bob, base: h.app.url };
}

async function meeting(stt: FakeStt, owner: Account) {
  const session = await h.app.context.sessions.start({ sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['mic'], notesLanguages: ['tr'] }, new CapturingSink(), owner.user.id);
  stt.current.final('Merhaba dunya', 'tr', 0, 1000);
  await tick();
  return session;
}

const end = async (s: { end(r: 'user'): Promise<void>; settled(): Promise<void> }) => {
  await s.end('user');
  await s.settled();
};

describe('delivery runner: own slots, 2 per user (§19.8)', () => {
  it('10 hanging autoSend destinations: at most 2 run at once and another user\'s email job is not delayed', async () => {
    const { stt, ana, bob, base } = await boot();
    let running = 0;
    let peak = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    hook.on('POST', '/hang', async () => {
      running++;
      peak = Math.max(peak, running);
      await gate;
      running--;
      return { status: 200 };
    });
    for (let i = 0; i < 10; i++) {
      const res = await post(`${base}/api/destinations`, { kind: 'webhook', name: `d${i}`, url: `${hook.url}/hang`, events: ['notes.ready'], autoSend: true }, { Cookie: ana.cookie });
      expect(res.status).toBe(201);
    }
    const anaSession = await meeting(stt, ana);
    await end(anaSession); // 10 auto deliveries are queued/running now
    await until(() => running === 2);
    await sleep(50);
    expect(running).toBe(2);

    // Bob's email (default runner) and webhook (delivery runner) are served while Ana's deliveries hang.
    const bobSession = await meeting(stt, bob);
    await end(bobSession);
    const mailRes = await post(`${base}/api/sessions/${bobSession.id}/email`, { to: ['x@example.com'], lang: 'tr', include: ['notes'] }, { Cookie: bob.cookie });
    expect(mailRes.status).toBe(202);
    const { jobId } = (await mailRes.json()) as { jobId: string };
    await until(() => h.app.context.integrations.jobStore.find(jobId)?.status === 'done');
    const bobDest = (await (await post(`${base}/api/destinations`, { kind: 'webhook', name: 'b', url: `${hook.url}/hang`, events: ['notes.ready'] }, { Cookie: bob.cookie })).json()) as CreateShareDestinationResponse;
    const bobShare = await post(`${base}/api/sessions/${bobSession.id}/share`, { destinationId: bobDest.destination.id }, { Cookie: bob.cookie });
    expect(bobShare.status).toBe(202);
    await until(() => running === 3);
    expect(peak).toBe(3); // Ana never above 2

    release();
    await h.app.context.integrations.jobs.whenIdle();
    expect(peak).toBeLessThanOrEqual(4);
    const jobs = h.app.context.integrations.jobStore;
    expect(h.logLines.filter((l) => l.includes('"msg":"export job finished"') && l.includes('"status":"done"')).length).toBeGreaterThanOrEqual(12);
    expect(jobs.countPending(ana.user.id)).toBe(0); // queued deliveries were waiting, not failed
  });

  it('GET /api/export-jobs/:id works for jobs of the delivery runner', async () => {
    const { stt, ana, base } = await boot();
    hook.on('POST', '/ok', { status: 200 });
    const dest = (await (await post(`${base}/api/destinations`, { kind: 'webhook', name: 'a', url: `${hook.url}/ok`, events: ['notes.ready'] }, { Cookie: ana.cookie })).json()) as CreateShareDestinationResponse;
    const session = await meeting(stt, ana);
    await end(session);
    const { jobId } = (await (await post(`${base}/api/sessions/${session.id}/share`, { destinationId: dest.destination.id }, { Cookie: ana.cookie })).json()) as { jobId: string };
    await h.app.context.integrations.jobs.whenIdle();
    const job = (await (await get(`${base}/api/export-jobs/${jobId}`, ana.cookie)).json()) as ExportJob;
    expect(job).toMatchObject({ status: 'done', destination: 'webhook' });
  });
});

describe('startup cleanup of sharing rows', () => {
  it('pending email_sends and share_deliveries become failed together with the export jobs', async () => {
    const { ana } = await boot();
    const db = (h.app.context.share as unknown as { options: { db: { prepare(s: string): { run(...a: unknown[]): unknown; all(): Array<Record<string, unknown>> } } } }).options.db;
    db.prepare("INSERT INTO email_sends (id, user_id, session_id, recipient_hashes, recipient_count, status, created_at, updated_at) VALUES ('e1', ?, 's1', '[]', 1, 'pending', 1, 1)").run(ana.user.id);
    db.prepare("INSERT INTO email_sends (id, user_id, session_id, recipient_hashes, recipient_count, status, created_at, updated_at) VALUES ('e2', ?, 's1', '[]', 1, 'sent', 1, 1)").run(ana.user.id);
    h.app.context.integrations.jobStore.failPending(Date.now());
    expect(db.prepare('SELECT id, status FROM email_sends ORDER BY id').all()).toEqual([
      { id: 'e1', status: 'failed' },
      { id: 'e2', status: 'sent' },
    ]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM share_deliveries WHERE status = 'pending'").all()).toEqual([{ n: 0 }]);
  });

  it('a restart does not leave a session\'s 3 sends used up', async () => {
    const { stt, ana, base } = await boot();
    const session = await meeting(stt, ana);
    await end(session);
    const mail = h.app.context.integrations as unknown;
    void mail;
    const db = (h.app.context.share as unknown as { options: { db: { prepare(s: string): { run(...a: unknown[]): unknown } } } }).options.db;
    for (let i = 0; i < 3; i++) db.prepare("INSERT INTO email_sends (id, user_id, session_id, recipient_hashes, recipient_count, status, created_at, updated_at) VALUES (?, ?, ?, '[]', 1, 'pending', ?, ?)").run(`p${i}`, ana.user.id, session.id, Date.now(), Date.now());
    const body = { to: ['x@example.com'], lang: 'tr', include: ['notes'] };
    expect((await post(`${base}/api/sessions/${session.id}/email`, body, { Cookie: ana.cookie })).status).toBe(429);
    h.app.context.integrations.jobStore.failPending(Date.now());
    expect((await post(`${base}/api/sessions/${session.id}/email`, body, { Cookie: ana.cookie })).status).toBe(202);
  });
});

describe('egress', () => {
  const servers: Server[] = [];
  afterEach(() => {
    for (const s of servers.splice(0)) (s.close(), s.closeAllConnections());
  });
  const req = { headers: {}, body: '{}' };

  it('the deadline covers DNS: a resolver that never answers times out', async () => {
    const client = new EgressClient({ resolve: () => new Promise(() => {}) });
    const started = Date.now();
    const err = (await client.post('https://slow.example.com/x', { ...req, timeoutMs: 100 }).then(() => null, (e: unknown) => e)) as EgressError;
    expect(err).toBeInstanceOf(EgressError);
    expect(err.kind).toBe('timeout');
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('DNS time is deducted from the request time', async () => {
    const server = createServer(() => {});
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    servers.push(server);
    const client = new EgressClient({ allowInsecureLoopback: true, resolve: async () => (await sleep(150), [{ address: '127.0.0.1', family: 4 }]) });
    const started = Date.now();
    const err = (await client.post(`http://a.loopback.test:${(server.address() as AddressInfo).port}/x`, { ...req, timeoutMs: 250 }).then(() => null, (e: unknown) => e)) as EgressError;
    expect(err.kind).toBe('timeout');
    expect(Date.now() - started).toBeLessThan(450);
  });

  it('a name mapped to 127.0.0.1 connects through the pinned lookup (the name is not resolvable by the OS)', async () => {
    const hits: string[] = [];
    const server = createServer((r, res) => (hits.push(`${r.url} ${r.headers.host}`), r.resume(), res.end('ok')));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    servers.push(server);
    const port = (server.address() as AddressInfo).port;
    const asked: string[] = [];
    const client = new EgressClient({ allowInsecureLoopback: true, resolve: async (host) => (asked.push(host), [{ address: '127.0.0.1', family: 4 }]) });
    const res = await client.post(`http://hooks.loopback.test:${port}/p`, req);
    expect(res.status).toBe(200);
    expect(asked).toEqual(['hooks.loopback.test']);
    expect(hits).toEqual([`/p hooks.loopback.test:${port}`]);
  });

  it('the pinned lookup answers with the checked address in both callback forms', () => {
    const lookup = pinnedLookup({ address: '127.0.0.1', family: 4 });
    const seen: unknown[][] = [];
    lookup('anything.example.com', { all: true }, (...a: unknown[]) => seen.push(a));
    lookup('anything.example.com', {}, (...a: unknown[]) => seen.push(a));
    expect(seen).toEqual([
      [null, [{ address: '127.0.0.1', family: 4 }]],
      [null, '127.0.0.1', 4],
    ]);
  });

  it('a .loopback.test name resolving to anything but 127.0.0.1 is still checked', async () => {
    const client = new EgressClient({ allowInsecureLoopback: true, resolve: async () => [{ address: '10.0.0.1', family: 4 }] });
    const err = (await client.post('http://x.loopback.test:1/x', req).then(() => null, (e: unknown) => e)) as EgressError;
    expect(err.kind).toBe('blocked');
  });

  it.each(['::ffff:0:7f00:1', '::ffff:0:a00:1', '::ffff:0:0:0', 'fec0::1', 'feff::1', '100::', '100::1'])('blocks %s', (a) => {
    expect(isBlockedAddress(a)).toBe(true);
  });

  it('IPv4-translated with a public embedded address is judged by that address; neighbours stay allowed', () => {
    expect(isBlockedAddress('::ffff:0:808:808')).toBe(false);
    expect(isBlockedAddress('100:0:0:1::1')).toBe(false);
    expect(isBlockedAddress('2606:4700::1111')).toBe(false);
  });
});

describe('Slack fallback text', () => {
  const notes = (title: string) => ({ ...SAMPLE_NOTES_EN, title });

  it('escapes mrkdwn in the fallback text: <!channel> cannot ping', () => {
    const m = buildSlackMessage(notes('Plan <!channel> & <@U123>'), 'https://x/y');
    expect(m.text).toBe('Plan &lt;!channel&gt; &amp; &lt;@U123&gt;');
    expect(m.text).not.toContain('<');
  });

  it('truncates the raw text first; the escaped result stays within the limit and never splits an entity', () => {
    for (const filler of ['&', '<', 'a', '😀&']) {
      const out = truncateEscaped(filler.repeat(5000), SLACK_SECTION_MAX);
      expect([...out].length).toBeLessThanOrEqual(SLACK_SECTION_MAX);
      expect(out.endsWith('…')).toBe(true);
      // every '&' starts a complete entity
      expect(out.replace(/&(amp|lt|gt);/g, '').includes('&')).toBe(false);
    }
    expect(truncateEscaped('short & sweet', 100)).toBe('short &amp; sweet');
    const m = buildSlackMessage(notes('&'.repeat(4000)), 'https://x/y');
    expect([...m.text].length).toBeLessThanOrEqual(SLACK_SECTION_MAX);
  });
});

describe('SMTP transport security', () => {
  it('smtp: to a non-loopback host requires STARTTLS; smtps: is TLS from the start; loopback may be plain', () => {
    expect(smtpTransportOptions('smtp://u:p%40ss@mail.example.com:587', 1000)).toMatchObject({ host: 'mail.example.com', port: 587, requireTLS: true, secure: false, auth: { user: 'u', pass: 'p@ss' } });
    expect(smtpTransportOptions('smtps://u:p@mail.example.com', 1000)).toMatchObject({ secure: true, port: 465 });
    expect(smtpTransportOptions('smtps://u:p@mail.example.com', 1000)).not.toHaveProperty('requireTLS');
    for (const host of ['127.0.0.1', 'localhost', '[::1]']) expect(smtpTransportOptions(`smtp://u:p@${host}:25`, 1000)).not.toHaveProperty('requireTLS');
  });

  it('a non-loopback smtp:// server without STARTTLS fails (retryable) and never receives AUTH', async () => {
    smtp = await new FakeSmtp().start();
    const sender = new SmtpEmailSender('smtp://user:secret-pw@mail.example.com:587', {
      timeoutMs: 2000,
      // The name is only the "configured" host; the connection goes to the local fake.
      transportOverrides: { host: '127.0.0.1', port: smtp.port },
    });
    const err = (await sender.send({ from: 'a@example.com', to: ['b@example.com'], subject: 's', html: 'h', text: 't', attachments: [] }).then(() => null, (e: unknown) => e)) as { retryable: boolean; message: string };
    expect(err).toMatchObject({ name: 'EmailSendError', retryable: true, message: 'Email could not be sent.' });
    expect(smtp.commands.some((c) => /^AUTH/i.test(c))).toBe(false);
    expect(smtp.commands.some((c) => c.includes('secret-pw'))).toBe(false);
    expect(smtp.mails).toHaveLength(0);
  });
});

describe('email subject from the title', () => {
  it('control characters and line breaks in the generated title never reach the header', () => {
    const view = sampleView({ notes: structuredClone(READY_INFO), finalNotes: [{ ...SAMPLE_NOTES_EN, title: 'Plan\r\nBcc: evil@example.com\u2028x\u0000' }] });
    const c = renderEmail({ doc: buildExportDocument(view, { lang: 'en', include: ['notes'], timeZone: 'UTC' }), lang: 'en', ownerName: 'A', noticeVersion: null, reportUrl: 'https://x/r', attachmentNames: [] });
    expect(c.subject).toBe('Meeting notes: Plan Bcc: evil@example.com x');
    expect(c.subject).not.toMatch(/[\u0000-\u001f\u2028\u2029]/);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// S8
import { parseConfig } from '../src/config';
import { truncateEscapedMarkup } from '../src/share/slack';
import { startTestApp } from './helpers/app';
import { createLogger } from '../src/log';

describe('SMTP_URL credentials', () => {
  it('a bad percent escape disables email without throwing', () => {
    for (const url of ['smtp://user:p%ZZword@smtp.example.com:587', 'smtp://us%ZZer:pw@smtp.example.com', 'smtps://u:%E0%A4%A@h.example.com']) {
      const s = parseConfig({ SMTP_URL: url, EMAIL_FROM: 'a@example.com' }).sharing;
      expect(s).toMatchObject({ emailEnabled: false, emailDisabledReason: 'SMTP_URL is not a valid smtp(s) URL', smtpUrl: null });
    }
    expect(parseConfig({ SMTP_URL: 'smtp://user:p%40ss@smtp.example.com:587?x=1', EMAIL_FROM: 'a@example.com' }).sharing.emailEnabled).toBe(true);
  });

  it('startApp logs a warning (without the value) and runs; email answers 503', async () => {
    const lines: string[] = [];
    const app = await startTestApp({ SMTP_URL: 'smtp://user:p%ZZword@smtp.example.com:587', EMAIL_FROM: 'a@example.com' }, undefined, { logger: createLogger({ level: 'debug', sink: (l) => lines.push(l) }) });
    try {
      const warn = lines.map((l) => JSON.parse(l)).find((l) => String(l.msg).startsWith('email disabled'));
      expect(warn).toMatchObject({ level: 'warn', msg: 'email disabled: SMTP_URL is not a valid smtp(s) URL' });
      expect(lines.join('\n')).not.toMatch(/p%ZZword|smtp\.example\.com/);
      expect(app.context.share.emailEnabled).toBe(false);
    } finally {
      await app.close();
    }
  });

  it('query parameters of SMTP_URL are ignored by the transport', () => {
    const o = smtpTransportOptions('smtp://u:p@mail.example.com:587?requireTLS=false&secure=true&host=evil.example', 1000);
    expect(o).toMatchObject({ host: 'mail.example.com', port: 587, secure: false, requireTLS: true });
  });
});

describe('pending cap and queued deliveries (S8)', () => {
  it('queued Slack/webhook deliveries do not cause 429 on the owner\'s own exports', async () => {
    const { stt, ana, base } = await boot();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    hook.on('POST', '/hang', async () => (await gate, { status: 200 }));
    const dest = (await (await post(`${base}/api/destinations`, { kind: 'webhook', name: 'd', url: `${hook.url}/hang`, events: ['notes.ready'] }, { Cookie: ana.cookie })).json()) as CreateShareDestinationResponse;
    const session = await meeting(stt, ana);
    await end(session);
    for (let i = 0; i < 6; i++) expect((await post(`${base}/api/sessions/${session.id}/share`, { destinationId: dest.destination.id }, { Cookie: ana.cookie })).status).toBe(202);
    expect(h.app.context.integrations.jobStore.countPending(ana.user.id)).toBe(6);
    expect(h.app.context.integrations.jobStore.countPendingExports(ana.user.id)).toBe(0);
    const mail = await post(`${base}/api/sessions/${session.id}/email`, { to: ['x@example.com'], lang: 'tr', include: ['notes'] }, { Cookie: ana.cookie });
    expect(mail.status).toBe(202);
    release();
    await h.app.context.integrations.jobs.whenIdle();
  });

  it('the session is loaded when the delivery starts; a session that is gone fails the job (not retryable)', async () => {
    const { stt, ana, base } = await boot();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let running = 0;
    hook.on('POST', '/hang', async () => (running++, await gate, { status: 200 }));
    const dest = (await (await post(`${base}/api/destinations`, { kind: 'webhook', name: 'd', url: `${hook.url}/hang`, events: ['notes.ready'] }, { Cookie: ana.cookie })).json()) as CreateShareDestinationResponse;
    const session = await meeting(stt, ana);
    await end(session);
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push(((await (await post(`${base}/api/sessions/${session.id}/share`, { destinationId: dest.destination.id }, { Cookie: ana.cookie })).json()) as { jobId: string }).jobId);
    await until(() => running === 2); // the third waits and has loaded nothing yet
    const real = h.app.context.sessions.find.bind(h.app.context.sessions);
    let loads = 0;
    const opts = (h.app.context.share as unknown as { options: { findSession: (id: string) => Promise<unknown> } }).options;
    const original = opts.findSession;
    opts.findSession = async (id) => (loads++, null);
    void real;
    release();
    await h.app.context.integrations.jobs.whenIdle();
    opts.findSession = original;
    expect(loads).toBe(1);
    const job = h.app.context.integrations.jobStore.find(ids[2]!)!;
    expect(job).toMatchObject({ status: 'failed', errorCode: 'EXPORT_FAILED', errorMessage: 'The session is no longer available.', retryable: false });
    expect(h.app.context.integrations.jobStore.find(ids[0]!)).toMatchObject({ status: 'done' });
  });
});

describe('Slack truncation (S8)', () => {
  it('2000 "a" + 2000 "&" keeps most of the text', () => {
    const out = truncateEscaped('a'.repeat(2000) + '&'.repeat(2000), SLACK_SECTION_MAX);
    expect([...out].length).toBeLessThanOrEqual(SLACK_SECTION_MAX);
    expect(out.startsWith('a'.repeat(2000))).toBe(true);
    expect(out.endsWith('…')).toBe(true);
    expect(out.replace(/&amp;/g, '').includes('&')).toBe(false);
  });

  it('a budget of 1 and tiny limits terminate', () => {
    expect(truncateEscaped('&&&&', 1)).toBe('…');
    expect(truncateEscaped('<<<<', 6)).toBe('&lt;…');
  });

  it('sections: a long overview of "&" and "<" is cut before escaping; every block stays within 3,000 and no entity is split', () => {
    for (const ch of ['&', '<', '>']) {
      const m = buildSlackMessage({ ...SAMPLE_NOTES_EN, overview: ch.repeat(5000), decisions: Array.from({ length: 300 }, () => ({ text: `${ch} decision`, sourceSegmentIds: [] })) }, 'https://x/y');
      for (const b of m.blocks as Array<{ type: string; text?: { text: string } }>) {
        if (b.type !== 'section') continue;
        expect([...b.text!.text].length).toBeLessThanOrEqual(SLACK_SECTION_MAX);
        expect(b.text!.text.replace(/&(amp|lt|gt);/g, '').includes('&')).toBe(false);
      }
    }
    expect(truncateEscapedMarkup('abc&am', 100)).toBe('abc&am');
    expect(truncateEscapedMarkup('abcdef&amp;gh', 9)).toBe('abcdef…');
  });
});

describe('delivery queue cap (S9)', () => {
  const insertPending = (userId: string, n: number) => {
    const jobs = h.app.context.integrations.jobStore;
    for (let i = 0; i < n; i++) jobs.create({ userId, sessionId: 's-x', destination: i % 2 ? 'webhook' : 'slack_webhook', now: Date.now() });
  };

  it('manual share over 30 queued+running → 429 retryable with retryAfterMs 60000 and Retry-After 60', async () => {
    const { stt, ana, bob, base } = await boot();
    hook.on('POST', '/ok', { status: 200 });
    const dest = (await (await post(`${base}/api/destinations`, { kind: 'webhook', name: 'd', url: `${hook.url}/ok`, events: ['notes.ready'] }, { Cookie: ana.cookie })).json()) as CreateShareDestinationResponse;
    const session = await meeting(stt, ana);
    await end(session);
    insertPending(ana.user.id, 29);
    expect((await post(`${base}/api/sessions/${session.id}/share`, { destinationId: dest.destination.id }, { Cookie: ana.cookie })).status).toBe(202); // the 30th
    const res = await post(`${base}/api/sessions/${session.id}/share`, { destinationId: dest.destination.id }, { Cookie: ana.cookie });
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('60');
    expect(((await res.json()) as { error: unknown }).error).toEqual({ code: 'RATE_LIMITED', message: 'Too many deliveries are waiting; try again later.', retryable: true, retryAfterMs: 60_000 });
    expect(h.app.context.share.deliveriesFull(bob.user.id)).toBe(false);
  });

  it('autoSend over the limit → a failed retryable job, nothing thrown into the notes path, no request sent', async () => {
    const { stt, ana, base } = await boot();
    hook.on('POST', '/ok', { status: 200 });
    await post(`${base}/api/destinations`, { kind: 'webhook', name: 'd', url: `${hook.url}/ok`, events: ['notes.ready'], autoSend: true }, { Cookie: ana.cookie });
    insertPending(ana.user.id, 30);
    const session = await meeting(stt, ana);
    await end(session);
    await h.app.context.integrations.jobs.whenIdle();
    expect(hook.count('POST', '/ok')).toBe(0);
    const jobs = (h.app.context.share as unknown as { options: { db: { prepare(s: string): { all(...a: unknown[]): Array<Record<string, unknown>> } } } }).options.db
      .prepare('SELECT status, error_code, error_message, retryable FROM export_jobs WHERE session_id = ?').all(session.id);
    expect(jobs).toEqual([{ status: 'failed', error_code: 'EXPORT_FAILED', error_message: 'Too many deliveries are waiting; try again later.', retryable: 1 }]);
    expect(h.logLines.some((l) => l.includes('auto share failed'))).toBe(false);
  });
});
