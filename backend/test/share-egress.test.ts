import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { checkDestinationUrl, EgressClient, EgressError, isBlockedAddress } from '../src/share/egress';

describe('checkDestinationUrl (static, no DNS)', () => {
  it.each([
    ['http://hooks.example.com/x', 'http'],
    ['ftp://hooks.example.com/x', 'ftp'],
    ['https://user:pw@hooks.example.com/x', 'userinfo'],
    ['https://127.0.0.1/x', 'IPv4 loopback'],
    ['https://169.254.169.254/latest/meta-data', 'metadata'],
    ['https://10.1.2.3/x', '10.x'],
    ['https://172.16.0.9/x', '172.16.x'],
    ['https://172.31.255.255/x', '172.31.x'],
    ['https://192.168.1.1/x', '192.168.x'],
    ['https://[::1]/x', 'IPv6 loopback'],
    ['https://[::ffff:127.0.0.1]/x', 'IPv4-mapped loopback'],
    ['https://[fe80::1]/x', 'link-local v6'],
    ['https://[fc00::1]/x', 'unique local v6'],
    ['https://[0:0:0:0:0:ffff:7f00:1]/x', 'hex mapped'],
    ['https://2130706433/x', 'decimal IPv4 (URL parser normalises to 127.0.0.1)'],
    ['https://0x7f.1/x', 'hex IPv4 (normalised)'],
    ['not a url', 'garbage'],
  ])('rejects %s (%s)', (url) => {
    expect(checkDestinationUrl(url).ok).toBe(false);
  });

  it('accepts public https names and addresses', () => {
    expect(checkDestinationUrl('https://hooks.slack.com/services/T/B/x').ok).toBe(true);
    expect(checkDestinationUrl('https://8.8.8.8/x').ok).toBe(true);
    expect(checkDestinationUrl('https://[2606:4700:4700::1111]/x').ok).toBe(true);
  });

  it('plain http to 127.0.0.1 only with the explicit test option', () => {
    expect(checkDestinationUrl('http://127.0.0.1:9/x').ok).toBe(false);
    expect(checkDestinationUrl('http://127.0.0.1:9/x', { allowInsecureLoopback: true }).ok).toBe(true);
    expect(checkDestinationUrl('http://10.0.0.1/x', { allowInsecureLoopback: true }).ok).toBe(false);
  });
});

describe('isBlockedAddress', () => {
  it.each([
    '0.0.0.0', '0.1.2.3', '10.0.0.1', '100.64.0.1', '100.127.255.255', '127.0.0.1', '127.255.255.255', '169.254.169.254',
    '172.16.0.1', '172.31.0.1', '192.0.0.1', '192.0.2.5', '192.168.0.1', '198.18.0.1', '198.19.255.255', '198.51.100.7',
    '203.0.113.9', '224.0.0.1', '239.255.255.255', '240.0.0.1', '255.255.255.255',
    '::', '::1', 'fc00::1', 'fdff::1', 'fe80::1', 'febf::1', 'ff02::1', '2001:db8::1', '2001:0:4136:e378:8000:63bf:3fff:fdd2',
    '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:a9fe:a9fe', '::127.0.0.1', '64:ff9b::7f00:1', '64:ff9b::a00:1', '64:ff9b:1::1',
    '2002:7f00:1::1', '2002:a9fe:a9fe::', 'fe80::1%eth0', 'garbage',
  ])('blocks %s', (a) => expect(isBlockedAddress(a)).toBe(true));

  it.each([
    '8.8.8.8', '1.1.1.1', '100.63.255.255', '100.128.0.1', '172.15.255.255', '172.32.0.1', '192.0.1.1', '198.17.255.255', '198.20.0.1',
    '223.255.255.255', '2606:4700:4700::1111', '2a00:1450:4001::200e', '::ffff:8.8.8.8', '64:ff9b::808:808', '2002:808:808::1',
  ])('allows %s', (a) => expect(isBlockedAddress(a)).toBe(false));
});

describe('EgressClient', () => {
  const servers: Array<{ close(): void }> = [];
  afterEach(() => {
    for (const s of servers.splice(0)) s.close();
  });
  const fake = async (handler: (url: string) => number, headers: Record<string, string> = {}) => {
    const hits: string[] = [];
    const server = createServer((req, res) => {
      hits.push(req.url ?? '');
      req.resume();
      res.writeHead(handler(req.url ?? ''), headers);
      res.end('x');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    servers.push({ close: () => (server.close(), server.closeAllConnections()) });
    return { hits, port: (server.address() as AddressInfo).port };
  };
  const req = { headers: { 'Content-Type': 'application/json' }, body: '{}' };
  const kindOf = async (p: Promise<unknown>) => ((await p.then(() => null, (e: unknown) => e)) as EgressError).kind;

  it('refuses http, private literals and the metadata address before any connection', async () => {
    const client = new EgressClient();
    for (const url of ['http://hooks.example.com/x', 'https://127.0.0.1/x', 'https://169.254.169.254/x', 'https://10.0.0.5/x', 'https://[::1]/x', 'https://[::ffff:127.0.0.1]/x', 'https://[fe80::1]/x', 'https://[fc00::1]/x']) {
      expect(['invalid', 'blocked']).toContain(await kindOf(client.post(url, req)));
    }
  });

  it('refuses a name whose resolver returns a private address', async () => {
    const client = new EgressClient({ resolve: async () => [{ address: '10.0.0.7', family: 4 }] });
    expect(await kindOf(client.post('https://internal.example.com/x', req))).toBe('blocked');
  });

  it('refuses a name with one public and one private address', async () => {
    const client = new EgressClient({ resolve: async () => [{ address: '8.8.8.8', family: 4 }, { address: '192.168.0.2', family: 4 }] });
    expect(await kindOf(client.post('https://mixed.example.com/x', req))).toBe('blocked');
  });

  it('a name that does not resolve is a network error', async () => {
    const client = new EgressClient({ resolve: async () => { throw new Error('ENOTFOUND'); } });
    expect(await kindOf(client.post('https://nx.example.com/x', req))).toBe('network');
  });

  it('test option: plain http to 127.0.0.1 works, the status is returned and redirects are NOT followed', async () => {
    const { hits, port } = await fake(() => 302, { Location: '/elsewhere' });
    const client = new EgressClient({ allowInsecureLoopback: true });
    const res = await client.post(`http://127.0.0.1:${port}/hook`, req);
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/elsewhere');
    expect(hits).toEqual(['/hook']);
  });

  it('pins the connection to the checked address even when the name would resolve elsewhere', async () => {
    const { hits, port } = await fake(() => 200);
    const client = new EgressClient({ allowInsecureLoopback: true, resolve: async () => { throw new Error('must not be called for a literal'); } });
    expect((await client.post(`http://127.0.0.1:${port}/a`, req)).status).toBe(200);
    expect(hits).toEqual(['/a']);
  });

  it('times out after timeoutMs', async () => {
    const server = createServer(() => {});
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    servers.push({ close: () => (server.close(), server.closeAllConnections()) });
    const client = new EgressClient({ allowInsecureLoopback: true });
    expect(await kindOf(client.post(`http://127.0.0.1:${(server.address() as AddressInfo).port}/x`, { ...req, timeoutMs: 100 }))).toBe('timeout');
  });

  it('error messages never contain the URL', async () => {
    const client = new EgressClient();
    const err = (await client.post('https://10.9.8.7/secret-path-123', req).then(() => null, (e: unknown) => e)) as Error;
    expect(err.message).not.toMatch(/secret-path|10\.9\.8\.7/);
  });
});
