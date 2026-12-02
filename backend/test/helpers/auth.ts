import type { AuthUser } from '@p01/shared';

export interface Account {
  user: AuthUser;
  /** `minuvo_session=…` ready for a Cookie header. */
  cookie: string;
}

export function post(url: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

/** `name=value` part of the Set-Cookie header. */
export function cookieOf(res: Response): string {
  const set = res.headers.get('set-cookie') ?? '';
  return set.split(';')[0]!;
}

export async function signup(base: string, name: string, email: string, password = 'password-123'): Promise<Account> {
  const res = await post(`${base}/api/auth/signup`, { name, email, password });
  if (res.status !== 201) throw new Error(`signup failed: ${res.status}`);
  const { user } = (await res.json()) as { user: AuthUser };
  return { user, cookie: cookieOf(res) };
}
