import type { IncomingMessage } from 'node:http';
import { describe, expect, it } from 'vitest';
import { clientIp, ipLimitKey } from '../src/http/client-ip';
import { clientIp as reExported } from '../src/http/auth';

function req(remote: string | undefined, xff?: string | string[]): IncomingMessage {
  return { socket: { remoteAddress: remote }, headers: xff === undefined ? {} : { 'x-forwarded-for': xff } } as unknown as IncomingMessage;
}
const LOOPBACK = ['127.0.0.0/8', '::1/128', '::ffff:127.0.0.0/104'];

describe('clientIp', () => {
  it('re-exported from http/auth', () => expect(reExported).toBe(clientIp));

  it('returns the peer when nobody is trusted, ignoring X-Forwarded-For', () => {
    expect(clientIp(req('203.0.113.9', '1.2.3.4'), [])).toBe('203.0.113.9');
  });

  it('untrusted peer with X-Forwarded-For gives the peer', () => {
    expect(clientIp(req('203.0.113.9', '1.2.3.4'), LOOPBACK)).toBe('203.0.113.9');
  });

  it('trusted peer without the header gives the peer', () => {
    expect(clientIp(req('127.0.0.1'), LOOPBACK)).toBe('127.0.0.1');
  });

  it('uses the right-most untrusted entry; spoofed left entries are ignored', () => {
    expect(clientIp(req('127.0.0.1', '6.6.6.6, 198.51.100.7'), LOOPBACK)).toBe('198.51.100.7');
    expect(clientIp(req('127.0.0.1', '198.51.100.7'), LOOPBACK)).toBe('198.51.100.7');
  });

  it('walks through two trusted proxies', () => {
    const trusted = ['10.0.0.0/8', '127.0.0.1'];
    expect(clientIp(req('127.0.0.1', '8.8.8.8, 198.51.100.7, 10.1.2.3'), trusted)).toBe('198.51.100.7');
  });

  it('handles several header lines', () => {
    expect(clientIp(req('127.0.0.1', ['6.6.6.6', '198.51.100.7, 127.0.0.2']), LOOPBACK)).toBe('198.51.100.7');
  });

  it('a malformed entry or an exhausted list gives the peer', () => {
    expect(clientIp(req('127.0.0.1', '198.51.100.7, garbage'), LOOPBACK)).toBe('127.0.0.1');
    expect(clientIp(req('127.0.0.1', '5.6.7.8, 127.0.0.2, , 127.0.0.3'), LOOPBACK)).toBe('127.0.0.1');
    expect(clientIp(req('127.0.0.1', '127.0.0.2, 127.0.0.3'), LOOPBACK)).toBe('127.0.0.1');
    expect(clientIp(req('127.0.0.1', ''), LOOPBACK)).toBe('127.0.0.1');
  });

  it('maps IPv4-mapped IPv6 peers and entries', () => {
    expect(clientIp(req('::ffff:203.0.113.9'), [])).toBe('203.0.113.9');
    expect(clientIp(req('::ffff:127.0.0.1', '198.51.100.7'), LOOPBACK)).toBe('198.51.100.7');
    expect(clientIp(req('127.0.0.1', '::ffff:198.51.100.7'), LOOPBACK)).toBe('198.51.100.7');
  });

  it('supports IPv6 trust and clients', () => {
    expect(clientIp(req('::1', '2001:db8::5'), LOOPBACK)).toBe('2001:db8::5');
    expect(clientIp(req('2001:db8::1', '1.1.1.1'), ['2001:db8::/32'])).toBe('1.1.1.1');
  });

  it('a missing remote address gives "unknown"', () => {
    expect(clientIp(req(undefined), [])).toBe('unknown');
    expect(clientIp(req(undefined, '1.2.3.4'), LOOPBACK)).toBe('unknown');
  });

  it('never throws on a broken request object', () => {
    expect(clientIp({} as IncomingMessage, LOOPBACK)).toBe('unknown');
  });
});

describe('ipLimitKey', () => {
  it('keeps IPv4 as is and unmaps mapped addresses', () => {
    expect(ipLimitKey('203.0.113.9')).toBe('203.0.113.9');
    expect(ipLimitKey('::ffff:203.0.113.9')).toBe('203.0.113.9');
    expect(ipLimitKey('unknown')).toBe('unknown');
  });

  it('maps IPv6 to its /64 prefix', () => {
    expect(ipLimitKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe('2001:db8:1:2::/64');
    expect(ipLimitKey('2001:db8:1:2::1')).toBe('2001:db8:1:2::/64');
    expect(ipLimitKey('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(ipLimitKey('2001:DB8::1')).toBe(ipLimitKey('2001:db8:0:0:ffff::9'));
    expect(ipLimitKey('::1')).toBe('0:0:0:0::/64');
  });
});
