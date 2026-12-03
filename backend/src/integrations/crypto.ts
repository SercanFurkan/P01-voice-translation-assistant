import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/** What is stored (encrypted) per connection. */
export interface TokenSet {
  accessToken: string;
  refreshToken?: string;
  /** Epoch ms when the access token expires, if the provider said so. */
  expiresAt?: number;
}

const VERSION = 'v1';

/** AAD binds a ciphertext to its row: a copy under another user or provider fails to decrypt. */
const aad = (userId: string, provider: string): Buffer => Buffer.from(`${userId}:${provider}`, 'utf8');

/** AES-256-GCM, random 12-byte IV per write. Format `v1.<iv>.<tag>.<ciphertext>` (base64url). */
export function encryptTokens(key: Buffer, userId: string, provider: string, tokens: TokenSet): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad(userId, provider));
  const body = Buffer.concat([cipher.update(JSON.stringify(tokens), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString('base64url'), tag.toString('base64url'), body.toString('base64url')].join('.');
}

/** Returns null for any failure (wrong key/AAD, tampering, bad format): callers treat it as `needs_reauth`. */
export function decryptTokens(key: Buffer, userId: string, provider: string, stored: string): TokenSet | null {
  try {
    const [version, ivB64, tagB64, bodyB64, extra] = stored.split('.');
    if (version !== VERSION || !ivB64 || !tagB64 || bodyB64 === undefined || extra !== undefined) return null;
    const iv = Buffer.from(ivB64, 'base64url');
    const tag = Buffer.from(tagB64, 'base64url');
    if (iv.length !== 12 || tag.length !== 16) return null;
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(aad(userId, provider));
    decipher.setAuthTag(tag);
    const text = Buffer.concat([decipher.update(Buffer.from(bodyB64, 'base64url')), decipher.final()]).toString('utf8');
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed !== 'object' || parsed === null || typeof (parsed as TokenSet).accessToken !== 'string') return null;
    return parsed as TokenSet;
  } catch {
    return null;
  }
}
