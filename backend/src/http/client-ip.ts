import { BlockList, isIP } from 'node:net';
import type { IncomingMessage } from 'node:http';

const lists = new Map<string, BlockList>();

/** BlockList of the TRUST_PROXY entries, cached per distinct config value. */
function trustedList(trustProxy: readonly string[]): BlockList {
  const key = trustProxy.join(',');
  let list = lists.get(key);
  if (list) return list;
  list = new BlockList();
  for (const entry of trustProxy) {
    const slash = entry.indexOf('/');
    const addr = slash < 0 ? entry : entry.slice(0, slash);
    const family = isIP(addr);
    if (family === 0) continue;
    const type = family === 4 ? 'ipv4' : 'ipv6';
    if (slash < 0) list.addAddress(addr, type);
    else list.addSubnet(addr, Number(entry.slice(slash + 1)), type);
  }
  if (lists.size > 16) lists.clear();
  lists.set(key, list);
  return list;
}

/** `::ffff:a.b.c.d` becomes `a.b.c.d`; other values are returned as they are. */
function unmap(ip: string): string {
  const m = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  return m ? m[1]! : ip;
}

function isTrusted(list: BlockList, ip: string): boolean {
  const family = isIP(ip);
  if (family === 0) return false;
  return list.check(ip, family === 4 ? 'ipv4' : 'ipv6');
}

/** Client address of an HTTP request or WS upgrade, honouring TRUST_PROXY. Never throws. */
export function clientIp(req: IncomingMessage, trustProxy: readonly string[]): string {
  try {
    const peer = unmap(req.socket?.remoteAddress ?? 'unknown');
    if (trustProxy.length === 0) return peer;
    const list = trustedList(trustProxy);
    if (!isTrusted(list, peer)) return peer;
    const raw = req.headers['x-forwarded-for'];
    const lines = Array.isArray(raw) ? raw : raw === undefined ? [] : [raw];
    const entries = lines.flatMap((l) => l.split(',')).map((e) => e.trim());
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = unmap(entries[i]!);
      if (isIP(entry) === 0) return peer; // malformed entry
      if (!isTrusted(list, entry)) return entry;
    }
    return peer; // ran out of entries
  } catch {
    return 'unknown';
  }
}

/** Bucket key for per-IP limits: IPv4 as is; IPv6 becomes its /64 prefix ("2001:db8:1:2::/64"). */
export function ipLimitKey(ip: string): string {
  const addr = unmap(ip);
  if (isIP(addr) !== 6) return addr;
  const groups = expandIpv6(addr);
  if (!groups) return addr;
  return `${groups.slice(0, 4).map((g) => g.toString(16)).join(':')}::/64`;
}

/** Eight 16-bit groups of an IPv6 address (handles `::`, zone ids and a trailing dotted IPv4). */
function expandIpv6(addr: string): number[] | null {
  let s = addr.split('%')[0]!;
  const v4 = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (v4) {
    const [a, b, c, d] = v4.slice(1).map(Number) as [number, number, number, number];
    s = s.slice(0, v4.index) + ((a << 8) | b).toString(16) + ':' + ((c << 8) | d).toString(16);
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] === '' ? [] : halves[0]!.split(':');
  const tail = halves.length === 2 ? (halves[1] === '' ? [] : halves[1]!.split(':')) : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const all = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...tail].map((g) => parseInt(g, 16));
  return all.length === 8 && all.every((n) => Number.isInteger(n)) ? all : null;
}
