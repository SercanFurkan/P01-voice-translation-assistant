/** Real accounts through the backend contract (docs/ARCHITECTURE.md, planned accounts). */
import {
  AuthError,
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
    this.fetchFn = options.fetch ?? ((...args) => fetch(...args));
  }

  async me(): Promise<User | null> {
    const response = await this.request('GET', '/api/auth/me');
    if (response.status === 401) return null;
    if (!response.ok) throw networkError();
    return this.readUser(response);
  }

  async signup(input: SignupInput): Promise<User> {
    const response = await this.request('POST', '/api/auth/signup', input);
    if (response.status === 409) throw new AuthError('EMAIL_TAKEN', 'An account with this email already exists', 'email');
    if (response.status === 400) throw new AuthError('INVALID_INPUT', 'Check the details and try again');
    if (!response.ok) throw networkError();
    return this.readUser(response);
  }

  async login(input: LoginInput): Promise<User> {
    const response = await this.request('POST', '/api/auth/login', input);
    if (response.status === 401) throw new AuthError('INVALID_CREDENTIALS', 'Email or password is incorrect');
    if (response.status === 400) throw new AuthError('INVALID_INPUT', 'Check the details and try again');
    if (!response.ok) throw networkError();
    return this.readUser(response);
  }

  async logout(): Promise<void> {
    const response = await this.request('POST', '/api/auth/logout');
    if (!response.ok) throw networkError();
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

function networkError(): AuthError {
  return new AuthError('NETWORK', 'Could not reach the server. Check your connection and try again');
}
