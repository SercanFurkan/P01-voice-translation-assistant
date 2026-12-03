export interface User {
  id: string;
  name: string;
  email: string;
}

export interface SignupInput {
  name: string;
  email: string;
  password: string;
}

export interface LoginInput {
  email: string;
  password: string;
}

export interface AuthService {
  /** The signed-in user, or null when there is no session. */
  me(): Promise<User | null>;
  signup(input: SignupInput): Promise<User>;
  login(input: LoginInput): Promise<User>;
  logout(): Promise<void>;
}

export type AuthErrorCode =
  | 'EMAIL_TAKEN'
  | 'INVALID_CREDENTIALS'
  | 'INVALID_INPUT'
  | 'RATE_LIMITED'
  | 'UNAUTHENTICATED'
  | 'STORAGE_UNAVAILABLE'
  | 'NETWORK';

export type AuthField = 'name' | 'email' | 'password';

export class AuthError extends Error {
  readonly code: AuthErrorCode;
  /** For INVALID_INPUT: which form field to flag, when known. */
  readonly field?: AuthField;

  constructor(code: AuthErrorCode, message: string, field?: AuthField) {
    super(message);
    this.name = 'AuthError';
    this.code = code;
    this.field = field;
  }
}

/** Emails are compared trimmed and lower-cased everywhere. */
export const normalizeEmail = (email: string): string => email.trim().toLowerCase();

export const MIN_PASSWORD_LENGTH = 8;
