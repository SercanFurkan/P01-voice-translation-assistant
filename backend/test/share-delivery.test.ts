import { createHmac } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { silentLogger } from '../src/log';
import { deliver, RETRY_DELAYS_MS } from '../src/share/delivery';
import { EgressClient } from '../src/share/egress';
import { buildSlackMessage, escapeMrkdwn, SLACK_HEADER_MAX, SLACK_SECTION_MAX, truncate } from '../src/share/slack';
import { buildWebhookPayload, signedWebhook, signWebhook } from '../src/share/webhook';
import { FakeServer } from './helpers/fake-providers';
import { SAMPLE_NOTES_EN, SAMPLE_NOTES_TR, sampleView } from './helpers/sample';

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

describe('Slack Block Kit', () => {
  const link = 'https://app.example.com/app/sessions/7f3c9a1b-0000-4000-8000-000000000001';

  it('golden: header, overview, decisions, action items, button; no transcript', () => {
    const msg = buildSlackMessage(SAMPLE_NOTES_EN, link);
    golden('slack-en.json', JSON.stringify(msg, null, 2) + '\n');
    expect(JSON.stringify(msg)).not.toContain('Hello, good morning');
  });

  it('golden (Turkish labels, owner not stated)', () => {
    golden('slack-tr.json', JSON.stringify(buildSlackMessage(SAMPLE_NOTES_TR, link), null, 2) + '\n');
  });

  it('action-item owner shows the current speaker name when a directory resolves ownerSpeakerId', () => {
    const notes = { ...SAMPLE_NOTES_EN, actionItems: [{ owner: 'Old', task: 'Do it', due: null, sourceSegmentIds: [], ownerSpeakerId: 'spk-1' }] };
    const text = JSON.stringify(buildSlackMessage(notes, link, { name: (id) => (id === 'spk-1' ? 'Ayse' : undefined) }));
    expect(text).toContain('*Ayse*');
    expect(text).not.toContain('Old');
    expect(JSON.stringify(buildSlackMessage(notes, link))).toContain('*Old*');
  });

  it('empty sections show the none label', () => {
    const msg = buildSlackMessage({ ...SAMPLE_NOTES_EN, overview: '', decisions: [], actionItems: [] }, link);
    const texts = (msg.blocks as Array<{ text?: { type: string; text: string } }>).filter((b) => b.text?.type === 'mrkdwn').map((b) => b.text?.text);
    expect(JSON.stringify(texts)).toContain('None.');
  });

  it('truncates the header at 150 and sections at 3,000 on a code-point boundary', () => {
    const title = `${'a'.repeat(149)}😀tail`;
    const long = '😀'.repeat(4000);
    const msg = buildSlackMessage({ ...SAMPLE_NOTES_EN, title, overview: long, decisions: [{ text: 'x'.repeat(5000), sourceSegmentIds: [] }] }, link);
    const blocks = msg.blocks as Array<{ type: string; text?: { text: string } }>;
    const header = blocks[0]!.text!.text;
    expect([...header]).toHaveLength(SLACK_HEADER_MAX);
    expect(header.endsWith('…')).toBe(true);
    expect(header).not.toMatch(/[\ud800-\udbff]…$/);
    for (const b of blocks.filter((x) => x.type === 'section')) {
      expect([...b.text!.text].length).toBeLessThanOrEqual(SLACK_SECTION_MAX);
      expect(b.text!.text).not.toMatch(/[\ud800-\udbff]$|^[\udc00-\udfff]/);
    }
    expect([...blocks[1]!.text!.text]).toHaveLength(SLACK_SECTION_MAX);
  });

  it('truncate keeps short text and escapes mrkdwn controls', () => {
    expect(truncate('abc', 3)).toBe('abc');
    expect(truncate('abcd', 3)).toBe('ab…');
    expect(escapeMrkdwn('a & <b> <!channel>')).toBe('a &amp; &lt;b&gt; &lt;!channel&gt;');
    const msg = buildSlackMessage({ ...SAMPLE_NOTES_EN, overview: 'ping <!channel> & <https://evil.example|click>' }, link);
    expect(JSON.stringify(msg)).not.toContain('<!channel>');
  });
});

describe('webhook signature', () => {
  const SECRET = 'whsec_test';
  const TIMESTAMP = '1700000000';
  const BODY = '{"event":"notes.ready","sessionId":"11111111-2222-4333-8444-555555555555","links":{"session":"https://app.example.com/app/sessions/11111111-2222-4333-8444-555555555555"}}';
  // Computed once (node:crypto HMAC-SHA256 over `${timestamp}.${body}`) and pinned.
  const KNOWN_HEX = '09a72a1c7efa35b0768824c99523e12f7f08a72859296a3dbba9a1f74f58fda9';

  it('matches the fixed test vector', () => {
    expect(signWebhook(SECRET, TIMESTAMP, BODY)).toBe(`sha256=${KNOWN_HEX}`);
  });

  it('matches an independent node:crypto computation', () => {
    expect(signWebhook(SECRET, TIMESTAMP, BODY)).toBe('sha256=' + createHmac('sha256', SECRET).update(TIMESTAMP + '.' + BODY).digest('hex'));
  });

  it('changes with the secret, the timestamp and the body', () => {
    const base = signWebhook(SECRET, TIMESTAMP, BODY);
    expect(signWebhook('whsec_other', TIMESTAMP, BODY)).not.toBe(base);
    expect(signWebhook(SECRET, '1700000001', BODY)).not.toBe(base);
    expect(signWebhook(SECRET, TIMESTAMP, BODY + ' ')).not.toBe(base);
  });

  it('signedWebhook sends the contract headers and signs the exact body bytes', () => {
    const payload = buildWebhookPayload(sampleView(), SAMPLE_NOTES_EN, 'https://app.example.com/app/sessions/x');
    const w = signedWebhook(payload, SECRET, 1_700_000_000_123);
    expect(w.headers).toMatchObject({ 'Content-Type': 'application/json', 'User-Agent': 'Minuvo-Webhook/1', 'X-Minuvo-Timestamp': '1700000000' });
    expect(w.headers['X-Minuvo-Signature']).toBe(signWebhook(SECRET, '1700000000', w.body));
    expect(JSON.parse(w.body)).toMatchObject({ event: 'notes.ready', sessionId: sampleView().sessionId, links: { session: 'https://app.example.com/app/sessions/x' } });
    expect(JSON.parse(w.body).notes.title).toBe('Release planning');
    expect(JSON.parse(w.body)).not.toHaveProperty('speakers');
  });
});

describe('delivery policy', () => {
  const fakes: Array<{ close(): Promise<void> }> = [];
  afterEach(async () => {
    for (const f of fakes.splice(0)) await f.close();
  });
  const setup = async () => {
    const server = await new FakeServer().start();
    fakes.push(server);
    const sleeps: number[] = [];
    const deps = { egress: new EgressClient({ allowInsecureLoopback: true }), sleep: async (ms: number) => void sleeps.push(ms), log: silentLogger, timeoutMs: 300 };
    const send = (path = '/hook') => deliver(deps, 'dest-1', `${server.url}${path}`, { headers: { 'Content-Type': 'application/json' }, body: '{}' });
    return { server, sleeps, send };
  };

  it('delivers on 2xx with one attempt', async () => {
    const { server, send, sleeps } = await setup();
    server.on('POST', '/hook', { status: 200 });
    expect(await send()).toEqual({ ok: true, httpStatus: 200, attempts: 1, retryable: false, reason: null });
    expect(sleeps).toEqual([]);
  });

  it('retries 5xx after 1 s, 5 s, 30 s, then fails retryable with the final status', async () => {
    const { server, send, sleeps } = await setup();
    server.on('POST', '/hook', { status: 503 });
    expect(await send()).toEqual({ ok: false, httpStatus: 503, attempts: 4, retryable: true, reason: 'status' });
    expect(sleeps).toEqual([...RETRY_DELAYS_MS]);
    expect(server.count('POST', '/hook')).toBe(4);
  });

  it('recovers when a retry succeeds', async () => {
    const { server, send, sleeps } = await setup();
    let n = 0;
    server.on('POST', '/hook', () => ({ status: ++n < 3 ? 500 : 204 }));
    expect(await send()).toMatchObject({ ok: true, httpStatus: 204, attempts: 3 });
    expect(sleeps).toEqual([1000, 5000]);
  });

  it('retries a timeout (4 attempts) and reports it retryable', async () => {
    const hang = createServer(() => {});
    await new Promise<void>((r) => hang.listen(0, '127.0.0.1', r));
    fakes.push({ close: async () => void (hang.close(), hang.closeAllConnections()) });
    const sleeps: number[] = [];
    const out = await deliver(
      { egress: new EgressClient({ allowInsecureLoopback: true }), sleep: async (ms) => void sleeps.push(ms), log: silentLogger, timeoutMs: 80 },
      'd',
      `http://127.0.0.1:${(hang.address() as AddressInfo).port}/hook`,
      { headers: {}, body: '{}' },
    );
    expect(out).toMatchObject({ ok: false, attempts: 4, retryable: true, reason: 'timeout', httpStatus: null });
    expect(sleeps).toEqual([1000, 5000, 30_000]);
  });

  it.each([400, 401, 403, 404, 410, 422])('does not retry %s', async (status) => {
    const { server, send, sleeps } = await setup();
    server.on('POST', '/hook', { status });
    expect(await send()).toEqual({ ok: false, httpStatus: status, attempts: 1, retryable: false, reason: 'status' });
    expect(sleeps).toEqual([]);
  });

  it('retries 429, honouring Retry-After up to 30 s', async () => {
    const { server, send, sleeps } = await setup();
    let n = 0;
    server.on('POST', '/hook', () => (++n === 1 ? { status: 429, headers: { 'Retry-After': '2' } } : n === 2 ? { status: 429, headers: { 'Retry-After': '600' } } : { status: 200 }));
    expect(await send()).toMatchObject({ ok: true, attempts: 3 });
    expect(sleeps).toEqual([2000, 30_000]);
  });

  it('a 429 without Retry-After uses the schedule', async () => {
    const { server, send, sleeps } = await setup();
    let n = 0;
    server.on('POST', '/hook', () => ({ status: ++n === 1 ? 429 : 200 }));
    await send();
    expect(sleeps).toEqual([1000]);
  });

  it('does not follow a 3xx redirect and does not retry it', async () => {
    const { server, send, sleeps } = await setup();
    server.on('POST', '/hook', { status: 302, headers: { Location: '/target' } });
    server.on('POST', '/target', { status: 200 });
    expect(await send()).toEqual({ ok: false, httpStatus: 302, attempts: 1, retryable: false, reason: 'status' });
    expect(server.count('POST', '/target')).toBe(0);
    expect(server.count('GET', '/target')).toBe(0);
    expect(sleeps).toEqual([]);
  });

  it('a blocked address fails at once, not retryable', async () => {
    const sleeps: number[] = [];
    const out = await deliver({ egress: new EgressClient(), sleep: async (ms) => void sleeps.push(ms), log: silentLogger }, 'd', 'https://169.254.169.254/x', { headers: {}, body: '{}' });
    expect(out).toMatchObject({ ok: false, attempts: 1, retryable: false, reason: 'blocked' });
    expect(sleeps).toEqual([]);
  });

  it('logs the status code or error name per attempt, nothing else', async () => {
    const { server } = await setup();
    server.on('POST', '/hook', { status: 500 });
    const lines: Array<[string, unknown]> = [];
    const log = { ...silentLogger, info: (m: string, f?: unknown) => void lines.push([m, f]) };
    await deliver({ egress: new EgressClient({ allowInsecureLoopback: true }), sleep: async () => {}, log, timeoutMs: 300 }, 'dest-9', `${server.url}/hook?token=SECRET`, { headers: {}, body: '{"x":1}' });
    expect(lines.map((l) => l[1])).toEqual([1, 2, 3, 4].map((attempt) => ({ destinationId: 'dest-9', attempt, statusCode: 500 })));
    expect(JSON.stringify(lines)).not.toMatch(/SECRET|127\.0\.0\.1/);
  });
});

