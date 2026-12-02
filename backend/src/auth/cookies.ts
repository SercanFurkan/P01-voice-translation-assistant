/** `Cookie` header → map. Malformed pairs are skipped; the first occurrence of a name wins. */
export function parseCookies(header: string | undefined): Map<string, string> {
  const out = new Map<string, string>();
  if (!header) return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    if (!name || out.has(name)) continue;
    let value = part.slice(eq + 1).trim();
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) value = value.slice(1, -1);
    try {
      out.set(name, decodeURIComponent(value));
    } catch {
      /* skip */
    }
  }
  return out;
}

export interface CookieOptions {
  maxAgeSec: number;
  secure: boolean;
}

/** `name=value; HttpOnly; SameSite=Lax; Path=/; Max-Age=…[; Secure]` (ARCHITECTURE §14.2). */
export function serializeSessionCookie(name: string, value: string, opts: CookieOptions): string {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'HttpOnly', 'SameSite=Lax', 'Path=/', `Max-Age=${Math.max(0, Math.floor(opts.maxAgeSec))}`];
  if (opts.secure) parts.push('Secure');
  return parts.join('; ');
}

/** Expires the cookie in the browser (logout). */
export function clearSessionCookie(name: string, secure: boolean): string {
  return serializeSessionCookie(name, '', { maxAgeSec: 0, secure });
}
