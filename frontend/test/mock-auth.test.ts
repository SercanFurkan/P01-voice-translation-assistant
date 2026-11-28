import { describe, expect, it } from 'vitest';
import { AuthError } from '../src/auth/auth-service';
import { MockAuthService } from '../src/auth/mock-auth';
import { memoryStorage } from './memory-storage';

const make = (storage: Storage | null = memoryStorage()) => new MockAuthService({ storage });
const ana = { name: 'Ana Kaya', email: 'ana@example.com', password: 'correct horse' };

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (e) {
    if (e instanceof AuthError) return e.code;
    throw e;
  }
  return 'NO_ERROR';
}

describe('MockAuthService', () => {
  it('signs up and returns the user from me()', async () => {
    const auth = make();
    expect(await auth.me()).toBeNull();
    const user = await auth.signup(ana);
    expect(user).toMatchObject({ name: 'Ana Kaya', email: 'ana@example.com' });
    expect(user.id).toBeTruthy();
    expect(await auth.me()).toEqual(user);
  });

  it('keeps the session across service instances on the same storage', async () => {
    const storage = memoryStorage();
    const user = await make(storage).signup(ana);
    expect(await make(storage).me()).toEqual(user);
  });

  it('treats emails as case and space insensitive (same account)', async () => {
    const storage = memoryStorage();
    const auth = make(storage);
    const user = await auth.signup({ ...ana, email: ' Ana@Example.com ' });
    expect(user.email).toBe('ana@example.com');
    await auth.logout();
    const again = await auth.login({ email: 'ana@example.com', password: ana.password });
    expect(again.id).toBe(user.id);
    expect(await codeOf(auth.signup({ ...ana, email: 'ANA@example.com' }))).toBe('EMAIL_TAKEN');
  });

  it('rejects a wrong password and unknown email with the same generic message', async () => {
    const auth = make();
    await auth.signup(ana);
    await auth.logout();
    await expect(auth.login({ email: ana.email, password: 'wrong password' })).rejects.toMatchObject({
      code: 'INVALID_CREDENTIALS',
      message: 'Email or password is incorrect',
    });
    await expect(auth.login({ email: 'nobody@example.com', password: 'whatever1' })).rejects.toMatchObject({
      code: 'INVALID_CREDENTIALS',
      message: 'Email or password is incorrect',
    });
    expect(await auth.me()).toBeNull();
  });

  it('validates input', async () => {
    const auth = make();
    expect(await codeOf(auth.signup({ ...ana, password: 'short' }))).toBe('INVALID_INPUT');
    expect(await codeOf(auth.signup({ ...ana, name: '   ' }))).toBe('INVALID_INPUT');
    expect(await codeOf(auth.signup({ ...ana, email: 'not-an-email' }))).toBe('INVALID_INPUT');
  });

  it('logout clears the session', async () => {
    const auth = make();
    await auth.signup(ana);
    await auth.logout();
    expect(await auth.me()).toBeNull();
  });

  it('reports STORAGE_UNAVAILABLE when there is no storage', async () => {
    const auth = make(null);
    expect(await auth.me()).toBeNull();
    await expect(auth.signup(ana)).rejects.toMatchObject({
      code: 'STORAGE_UNAVAILABLE',
      message: "Accounts can't be saved in this browser",
    });
    expect(await codeOf(auth.login({ email: ana.email, password: ana.password }))).toBe('STORAGE_UNAVAILABLE');
  });

  it('reports STORAGE_UNAVAILABLE when writing throws (quota or blocked)', async () => {
    const storage = memoryStorage();
    storage.setItem = () => {
      throw new Error('QuotaExceededError');
    };
    expect(await codeOf(make(storage).signup(ana))).toBe('STORAGE_UNAVAILABLE');
  });

  it('never stores the plain password and salts each account', async () => {
    const storage = memoryStorage();
    const auth = make(storage);
    await auth.signup(ana);
    await auth.signup({ name: 'Bo', email: 'bo@example.com', password: ana.password });
    const raw = storage.getItem('minuvo.accounts.v1') ?? '';
    expect(raw).not.toContain(ana.password);
    const accounts = JSON.parse(raw) as { salt: string; hash: string }[];
    expect(accounts).toHaveLength(2);
    expect(accounts[0]?.salt).not.toBe(accounts[1]?.salt);
    expect(accounts[0]?.hash).not.toBe(accounts[1]?.hash);
    expect(storage.getItem('minuvo.session.v1')).toBeTruthy();
  });

  it('ignores corrupted stored data', async () => {
    const storage = memoryStorage();
    storage.setItem('minuvo.accounts.v1', '{not json');
    storage.setItem('minuvo.session.v1', '{also not');
    const auth = make(storage);
    expect(await auth.me()).toBeNull();
    expect((await auth.signup(ana)).email).toBe(ana.email);
  });
});
