import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';

/*
 * SSRF guard for outbound webhook deliveries (ARCHITECTURE §19.6, OWASP SSRF prevention):
 * https only, no userinfo, every resolved address checked against the blocked ranges, the connection pinned to the
 * checked address (no DNS rebinding between check and connect), no redirects, 5 s timeout.
 */

export class EgressError extends Error {
  constructor(
    readonly kind: 'invalid' | 'blocked' | 'timeout' | 'network',
  ) {
    // Never include the URL, host or address: they can be secrets (Slack webhook paths) or internal topology.
    super(`egress ${kind}`);
    this.name = 'EgressError';
  }
}

type V4 = readonly [number, number, number, number];

/** [base, prefix length] */
const BLOCKED_V4: ReadonlyArray<readonly [V4, number]> = [
  [[0, 0, 0, 0], 8],
  [[10, 0, 0, 0], 8],
  [[100, 64, 0, 0], 10],
  [[127, 0, 0, 0], 8],
  [[169, 254, 0, 0], 16],
  [[172, 16, 0, 0], 12],
  [[192, 0, 0, 0], 24],
  [[192, 0, 2, 0], 24],
  [[192, 168, 0, 0], 16],
  [[198, 18, 0, 0], 15],
  [[198, 51, 100, 0], 24],
  [[203, 0, 113, 0], 24],
  [[224, 0, 0, 0], 4],
  [[240, 0, 0, 0], 4],
];

function parseV4(text: string): V4 | null {
  const parts = text.split('.');
  if (parts.length !== 4) return null;
  const out: number[] = [];
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n > 255) return null;
    out.push(n);
  }
  return out as unknown as V4;
}

const toInt = (a: V4): number => ((a[0] << 24) | (a[1] << 16) | (a[2] << 8) | a[3]) >>> 0;

function blockedV4(a: V4): boolean {
  const n = toInt(a);
  return BLOCKED_V4.some(([base, bits]) => {
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return (n & mask) === (toInt(base) & mask);
  });
}

/** 16 bytes of an IPv6 address (zone id stripped, dotted IPv4 tail supported), or null. */
function parseV6(text: string): number[] | null {
  let t = text.split('%')[0]!;
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(t);
  if (dotted) {
    const v4 = parseV4(dotted[1]!);
    if (!v4) return null;
    t = t.slice(0, t.length - dotted[1]!.length) + ((v4[0] << 8) | v4[1]).toString(16) + ':' + ((v4[2] << 8) | v4[3]).toString(16);
  }
  const halves = t.split('::');
  if (halves.length > 2) return null;
  const groups = (s: string): string[] => (s === '' ? [] : s.split(':'));
  const head = groups(halves[0]!);
  const tail = halves.length === 2 ? groups(halves[1]!) : [];
  if (halves.length === 1 ? head.length !== 8 : head.length + tail.length > 7) return null;
  const all = halves.length === 1 ? head : [...head, ...Array<string>(8 - head.length - tail.length).fill('0'), ...tail];
  const bytes: number[] = [];
  for (const g of all) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null;
    const n = parseInt(g, 16);
    bytes.push(n >> 8, n & 0xff);
  }
  return bytes;
}

function blockedV6(b: number[]): boolean {
  const zeros = (from: number, to: number): boolean => b.slice(from, to).every((x) => x === 0);
  const embedded = (at: number): V4 => [b[at]!, b[at + 1]!, b[at + 2]!, b[at + 3]!];
  // ::/96 (unspecified, loopback, IPv4-compatible) and ::ffff:0:0/96 (IPv4-mapped): judged by the embedded IPv4.
  if (zeros(0, 10) && ((b[10] === 0 && b[11] === 0) || (b[10] === 0xff && b[11] === 0xff))) return blockedV4(embedded(12));
  // 64:ff9b::/96 NAT64: embedded IPv4; 64:ff9b:1::/48 local-use translation: blocked.
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b) {
    if (zeros(4, 12)) return blockedV4(embedded(12));
    if (b[4] === 0 && b[5] === 1) return true;
  }
  // 2002::/16 6to4: embedded IPv4 in bytes 2..5.
  if (b[0] === 0x20 && b[1] === 0x02) return blockedV4(embedded(2));
  // ::ffff:0:0:0/96 IPv4-translated (SIIT): judged by the embedded IPv4 too.
  if (zeros(0, 8) && b[8] === 0xff && b[9] === 0xff && b[10] === 0 && b[11] === 0) return blockedV4(embedded(12));
  if (b[0] === 0x01 && b[1] === 0x00 && zeros(2, 8)) return true; // 100::/64 discard-only
  if (b[0] === 0xfe && (b[1]! & 0xc0) === 0xc0) return true; // fec0::/10 site local (deprecated)
  if ((b[0]! & 0xfe) === 0xfc) return true; // fc00::/7 unique local
  if (b[0] === 0xfe && (b[1]! & 0xc0) === 0x80) return true; // fe80::/10 link local
  if (b[0] === 0xff) return true; // ff00::/8 multicast
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return true; // 2001:db8::/32 documentation
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0 && b[3] === 0) return true; // 2001::/32 Teredo
  return false;
}

/** True for loopback, private, link-local, metadata, multicast, reserved and documentation addresses (unparseable → true). */
export function isBlockedAddress(address: string): boolean {
  const host = address.replace(/^\[|\]$/g, '');
  const kind = isIP(host.split('%')[0]!);
  if (kind === 4) {
    const v4 = parseV4(host);
    return v4 === null || blockedV4(v4);
  }
  if (kind === 6) {
    const v6 = parseV6(host);
    return v6 === null || blockedV6(v6);
  }
  return true;
}

const LOOPBACK_TEST_SUFFIX = '.loopback.test';

export type UrlCheck = { ok: true; url: URL } | { ok: false; reason: string };

export interface StaticCheckOptions {
  /** Tests only: also accept plain `http:` to 127.0.0.1 and to names ending `.loopback.test`. Never set from env. */
  allowInsecureLoopback?: boolean;
}

/** Checks that need no DNS: scheme, userinfo, IP literals. Used when a destination is created and again before sending. */
export function checkDestinationUrl(raw: string, options: StaticCheckOptions = {}): UrlCheck {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: 'The URL is not valid.' };
  }
  const loopbackOk = options.allowInsecureLoopback === true && url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname.endsWith(LOOPBACK_TEST_SUFFIX));
  if (url.protocol !== 'https:' && !loopbackOk) return { ok: false, reason: 'The URL must use https.' };
  if (url.username !== '' || url.password !== '') return { ok: false, reason: 'The URL must not contain credentials.' };
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (host === '') return { ok: false, reason: 'The URL has no host.' };
  if (!loopbackOk && isIP(host) !== 0 && isBlockedAddress(host)) return { ok: false, reason: 'The URL points to a blocked address.' };
  return { ok: true, url };
}

export interface ResolvedAddress {
  address: string;
  family: number;
}

export interface EgressOptions extends StaticCheckOptions {
  /** DNS resolver (tests inject one). Default `dns.lookup(host, {all: true})`. */
  resolve?: (host: string) => Promise<ResolvedAddress[]>;
}

export interface EgressRequest {
  headers: Record<string, string>;
  body: string | Buffer;
  /** Default 5000. */
  timeoutMs?: number;
}

export interface EgressResponse {
  status: number;
  headers: IncomingHttpHeaders;
}

const defaultResolve = async (host: string): Promise<ResolvedAddress[]> => dnsLookup(host, { all: true, verbatim: true });

type LookupCallback = (err: Error | null, address: string | Array<{ address: string; family: number }>, family?: number) => void;

/** `net` lookup that always answers with the checked address, in both callback forms (`all: true` and single). */
export function pinnedLookup(pinned: ResolvedAddress): (host: string, opts: unknown, cb: unknown) => void {
  return (_host, opts, cb) => {
    const callback = cb as LookupCallback;
    if ((opts as { all?: boolean }).all) callback(null, [{ address: pinned.address, family: pinned.family }]);
    else callback(null, pinned.address, pinned.family);
  };
}

/** Guarded outbound POSTs. Redirects are never followed: a 3xx is returned as it is. */
export class EgressClient {
  constructor(private readonly options: EgressOptions = {}) {}

  async post(rawUrl: string, req: EgressRequest): Promise<EgressResponse> {
    const checked = checkDestinationUrl(rawUrl, this.options);
    if (!checked.ok) throw new EgressError('invalid');
    const url = checked.url;
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const insecure = url.protocol === 'http:'; // only possible with allowInsecureLoopback (checked above)

    // One deadline bounds DNS + connect + TLS + response.
    const timeoutMs = req.timeoutMs ?? 5000;
    const deadline = Date.now() + timeoutMs;
    let addresses: ResolvedAddress[];
    if (isIP(host) !== 0) addresses = [{ address: host, family: isIP(host) }];
    else {
      let timer: NodeJS.Timeout | undefined;
      try {
        addresses = await Promise.race([
          (this.options.resolve ?? defaultResolve)(host),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new EgressError('timeout')), timeoutMs);
          }),
        ]);
      } catch (err) {
        throw err instanceof EgressError ? err : new EgressError('network');
      } finally {
        clearTimeout(timer);
      }
    }
    if (addresses.length === 0) throw new EgressError('network');
    // Any blocked address among the answers refuses the whole name (a mixed answer is a rebinding trick).
    // (Test option: a name ending `.loopback.test` may resolve to 127.0.0.1 and nothing else.)
    const loopbackOnly = insecure && addresses.every((a) => a.address === '127.0.0.1');
    if (!loopbackOnly && addresses.some((a) => isBlockedAddress(a.address))) throw new EgressError('blocked');
    const pinned = addresses[0]!;

    const remainingMs = Math.max(1, deadline - Date.now());
    const body = typeof req.body === 'string' ? Buffer.from(req.body, 'utf8') : req.body;
    return new Promise<EgressResponse>((resolve, reject) => {
      let settled = false;
      const done = (fn: () => void): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn();
      };
      const send = insecure ? httpRequest : httpsRequest;
      const request = send(
        {
          host,
          port: url.port === '' ? undefined : Number(url.port),
          path: `${url.pathname}${url.search}`,
          method: 'POST',
          headers: { ...req.headers, 'Content-Length': String(body.length) },
          servername: insecure ? undefined : host,
          // The only address the socket may use is the one that passed the check.
          lookup: pinnedLookup(pinned),
        },
        (res) => {
          res.resume();
          res.on('end', () => done(() => resolve({ status: res.statusCode ?? 0, headers: res.headers })));
          res.on('error', () => done(() => reject(new EgressError('network'))));
        },
      );
      const timer = setTimeout(() => {
        request.destroy();
        done(() => reject(new EgressError('timeout')));
      }, remainingMs);
      request.on('error', () => done(() => reject(new EgressError('network'))));
      request.end(body);
    });
  }
}
