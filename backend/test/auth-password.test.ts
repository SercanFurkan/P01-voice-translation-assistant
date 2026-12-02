import { describe, expect, it } from 'vitest';
import { hashPassword, parsePasswordHash, SCRYPT_PARAMS, verifyPassword } from '../src/auth/password';

describe('password hashing (scrypt)', () => {
  it('uses the documented cost parameters', () => {
    expect(SCRYPT_PARAMS).toEqual({ N: 32_768, r: 8, p: 1, keyLength: 64, saltLength: 16 });
  });

  it('stores the parameters, a 16-byte salt and a 64-byte key with every hash', async () => {
    const parsed = parsePasswordHash(await hashPassword('correct horse'))!;
    expect(parsed).not.toBeNull();
    expect([parsed.N, parsed.r, parsed.p]).toEqual([32_768, 8, 1]);
    expect(parsed.salt).toHaveLength(16);
    expect(parsed.key).toHaveLength(64);
  });

  it('verifies the right password and rejects a wrong one', async () => {
    const stored = await hashPassword('correct horse');
    expect(await verifyPassword('correct horse', stored)).toBe(true);
    expect(await verifyPassword('correct horsE', stored)).toBe(false);
    expect(await verifyPassword('', stored)).toBe(false);
  });

  it('gives two different hashes for the same password (random salt)', async () => {
    const [a, b] = await Promise.all([hashPassword('same password'), hashPassword('same password')]);
    expect(a).not.toBe(b);
    expect(await verifyPassword('same password', a)).toBe(true);
    expect(await verifyPassword('same password', b)).toBe(true);
  });

  it('never verifies a malformed hash and never contains the password', async () => {
    expect(await verifyPassword('x', 'not-a-hash')).toBe(false);
    expect(await verifyPassword('x', 'scrypt$0$8$1$$')).toBe(false);
    expect(await hashPassword('Sup3rSecret!')).not.toContain('Sup3rSecret!');
  });
});
