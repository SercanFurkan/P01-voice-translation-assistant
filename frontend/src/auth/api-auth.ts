/** Real accounts through the backend contract (docs/ARCHITECTURE.md §14). */
import { copy } from '../copy/copy';
import { apiFetch } from '../net/http';
import {
  AuthError,
  type AuthErrorCode,
  type AuthService,
  type LoginInput,
  type SignupInput,
  type User,
} from './auth-service';

export interface ApiAuthOptions {
  baseUrl?: string;
  fetch?: typeof fetch;
}

export class ApiAuthService implements AuthService {
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;

  constructor(options: ApiAuthOptions = {}) {
    this.baseUrl = options.baseUrl ?? '';
    this.fetchFn = options.fetch ?? (apiFetch as typeof fetch);
  }

  async me(): Promise<User | null> {
    const response = await this.request('GET', '/api/auth/me');
    if (response.status === 401) return null;
    if (!response.ok) throw await this.failure(response);
    return this.readUser(response);
  }

  async signup(input: SignupInput): Promise<User> {
    const response = await this.request('POST', '/api/auth/signup', input);
    if (!response.ok) throw await this.failure(response);
    return this.readUser(response);
  }

  async login(input: LoginInput): Promise<User> {
    const response = await this.request('POST', '/api/auth/login', input);
    if (!response.ok) throw await this.failure(response);
    return this.readUser(response);
  }

  async logout(): Promise<void> {
    const response = await this.request('POST', '/api/auth/logout');
    if (!response.ok) throw await this.failure(response);
  }

  private async request(method: 'GET' | 'POST', path: string, body?: unknown): Promise<Response> {
    try {
      return await this.fetchFn(this.baseUrl + path, {
        method,
        credentials: 'include',
        headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw networkError();
    }
  }

  /** Maps the backend's error code (status as fallback) to a user-facing AuthError. */
  private async failure(response: Response): Promise<AuthError> {
    let serverCode: string | undefined;
    try {
      const data = (await response.json()) as { error?: { code?: unknown } };
      if (typeof data.error?.code === 'string') serverCode = data.error.code;
    } catch {
      /* no JSON body: fall back to the status */
    }
    const code = codeFor(serverCode, response.status);
    switch (code) {
      case 'EMAIL_TAKEN':
        return new AuthError(code, copy.authErrors.emailTaken, 'email');
      case 'INVALID_CREDENTIALS':
        return new AuthError(code, copy.authErrors.invalidCredentials);
      case 'RATE_LIMITED': {
        const wait = Number(response.headers.get('retry-after'));
        return new AuthError(code, copy.authErrors.rateLimited(Number.isFinite(wait) && wait > 0 ? wait : undefined));
      }
      case 'UNAUTHENTICATED':
        return new AuthError(code, copy.authErrors.unauthenticated);
      case 'INVALID_INPUT':
        return new AuthError(code, copy.authErrors.invalidInput);
      default:
        return networkError();
    }
  }

  private async readUser(response: Response): Promise<User> {
    try {
      const data = (await response.json()) as { user?: User };
      if (data.user && typeof data.user.id === 'string') return data.user;
    } catch {
      /* fall through */
    }
    throw networkError();
  }
}

function codeFor(serverCode: string | undefined, status: number): AuthErrorCode {
  switch (serverCode) {
    case 'EMAIL_TAKEN':
    case 'INVALID_CREDENTIALS':
    case 'RATE_LIMITED':
    case 'UNAUTHENTICATED':
      return serverCode;
    case 'INVALID_MESSAGE':
      return 'INVALID_INPUT';
  }
  if (status === 409) return 'EMAIL_TAKEN';
  if (status === 429) return 'RATE_LIMITED';
  if (status === 401) return 'INVALID_CREDENTIALS';
  if (status === 400) return 'INVALID_INPUT';
  return 'NETWORK';
}

function networkError(): AuthError {
  return new AuthError('NETWORK', copy.authErrors.network);
}
