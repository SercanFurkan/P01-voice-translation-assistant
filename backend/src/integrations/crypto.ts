import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/** What is stored (encrypted) per connection. */
export interface TokenSet {
  accessToken: string;
  refreshToken?: string;
  /** Epoch ms when the access token expires, if the provider said so. */
  expiresAt?: number;
}

const VERSION = 'v1';

/** AES-256-GCM, random 12-byte IV per write. Format `v1.<iv>.<tag>.<ciphertext>` (base64url). */
export function encryptTokens(key: Buffer, userId: string, provider: string, tokens: TokenSet): string {
  return encryptText(key, `${userId}:${provider}`, JSON.stringify(tokens));
}

/** Same format for any text; `aadText` binds the ciphertext to its row (e.g. `<userId>:destination:<id>`). */
export function encryptText(key: Buffer, aadText: string, text: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aadText, 'utf8'));
  const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString('base64url'), tag.toString('base64url'), body.toString('base64url')].join('.');
}

/** Returns null for any failure (wrong key/AAD, tampering, bad format): callers treat it as `needs_reauth`. */
export function decryptTokens(key: Buffer, userId: string, provider: string, stored: string): TokenSet | null {
  const text = decryptText(key, `${userId}:${provider}`, stored);
  if (text === null) return null;
  try {
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed !== 'object' || parsed === null || typeof (parsed as TokenSet).accessToken !== 'string') return null;
    return parsed as TokenSet;
  } catch {
    return null;
  }
}

/** Counterpart of {@link encryptText}; null for any failure. */
export function decryptText(key: Buffer, aadText: string, stored: string): string | null {
  try {
    const [version, ivB64, tagB64, bodyB64, extra] = stored.split('.');
    if (version !== VERSION || !ivB64 || !tagB64 || bodyB64 === undefined || extra !== undefined) return null;
    const iv = Buffer.from(ivB64, 'base64url');
    const tag = Buffer.from(tagB64, 'base64url');
    if (iv.length !== 12 || tag.length !== 16) return null;
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(Buffer.from(aadText, 'utf8'));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(Buffer.from(bodyB64, 'base64url')), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}
