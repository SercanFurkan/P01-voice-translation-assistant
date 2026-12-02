/**
 * Demo-only accounts kept in localStorage. Passwords are salted SHA-256 hashes, which is
 * NOT real security: this service exists so the product can be shown without a backend.
 */
import {
  AuthError,
  MIN_PASSWORD_LENGTH,
  normalizeEmail,
  type AuthService,
  type LoginInput,
  type SignupInput,
  type User,
} from './auth-service';

export const ACCOUNTS_KEY = 'minuvo.accounts.v1';
export const SESSION_KEY = 'minuvo.session.v1';

interface StoredAccount {
  id: string;
  name: string;
  email: string;
  salt: string;
  hash: string;
}

export interface MockAuthOptions {
  /** Pass `null` to simulate unavailable storage. Defaults to `localStorage` when reachable. */
  storage?: Storage | null;
  crypto?: Crypto;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const STORAGE_MESSAGE = "Accounts can't be saved in this browser";

function defaultStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

const toHex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

export class MockAuthService implements AuthService {
  private readonly storage: Storage | null;
  private readonly crypto: Crypto;

  constructor(options: MockAuthOptions = {}) {
    this.storage = options.storage === undefined ? defaultStorage() : options.storage;
    this.crypto = options.crypto ?? globalThis.crypto;
  }

  async me(): Promise<User | null> {
    const id = this.read(SESSION_KEY);
    if (typeof id !== 'string') return null;
    const account = this.accounts().find((a) => a.id === id);
    return account ? toUser(account) : null;
  }

  async signup(input: SignupInput): Promise<User> {
    const name = input.name.trim();
    const email = normalizeEmail(input.email);
    if (!name) throw new AuthError('INVALID_INPUT', 'Enter your name', 'name');
    if (!EMAIL_RE.test(email)) throw new AuthError('INVALID_INPUT', 'Enter a valid email address', 'email');
    if (input.password.length < MIN_PASSWORD_LENGTH) {
      throw new AuthError('INVALID_INPUT', `Use at least ${MIN_PASSWORD_LENGTH} characters`, 'password');
    }
    this.requireStorage();

    const accounts = this.accounts();
    if (accounts.some((a) => a.email === email)) {
      throw new AuthError('EMAIL_TAKEN', 'An account with this email already exists', 'email');
    }
    const salt = toHex(this.crypto.getRandomValues(new Uint8Array(16)));
    const account: StoredAccount = {
      id: this.crypto.randomUUID(),
      name,
      email,
      salt,
      hash: await this.hash(salt, input.password),
    };
    this.write(ACCOUNTS_KEY, [...accounts, account]);
    this.write(SESSION_KEY, account.id);
    return toUser(account);
  }

  async login(input: LoginInput): Promise<User> {
    this.requireStorage();
    const email = normalizeEmail(input.email);
    const account = this.accounts().find((a) => a.email === email);
    const hash = account ? await this.hash(account.salt, input.password) : null;
    if (!account || hash !== account.hash) {
      throw new AuthError('INVALID_CREDENTIALS', 'Email or password is incorrect');
    }
    this.write(SESSION_KEY, account.id);
    return toUser(account);
  }

  async logout(): Promise<void> {
    try {
      this.storage?.removeItem(SESSION_KEY);
    } catch {
      /* nothing to clear */
    }
  }

  private async hash(salt: string, password: string): Promise<string> {
    const data = new TextEncoder().encode(salt + password);
    return toHex(new Uint8Array(await this.crypto.subtle.digest('SHA-256', data)));
  }

  private requireStorage(): void {
    if (!this.storage) throw new AuthError('STORAGE_UNAVAILABLE', STORAGE_MESSAGE);
  }

  private read(key: string): unknown {
    try {
      const raw = this.storage?.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  private write(key: string, value: unknown): void {
    try {
      this.requireStorage();
      this.storage?.setItem(key, JSON.stringify(value));
    } catch (e) {
      if (e instanceof AuthError) throw e;
      throw new AuthError('STORAGE_UNAVAILABLE', STORAGE_MESSAGE);
    }
  }

  private accounts(): StoredAccount[] {
    const value = this.read(ACCOUNTS_KEY);
    return Array.isArray(value) ? (value as StoredAccount[]).filter(isAccount) : [];
  }
}

function isAccount(value: unknown): value is StoredAccount {
  const a = value as Partial<StoredAccount> | null;
  return (
    !!a &&
    typeof a.id === 'string' &&
    typeof a.name === 'string' &&
    typeof a.email === 'string' &&
    typeof a.salt === 'string' &&
    typeof a.hash === 'string'
  );
}

function toUser(account: StoredAccount): User {
  return { id: account.id, name: account.name, email: account.email };
}
