import { describe, expect, it, vi } from 'vitest';
import { ApiAuthService } from '../src/auth/api-auth';
import type { AuthError } from '../src/auth/auth-service';

const json = (status: number, body?: unknown) =>
  new Response(status === 204 || body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
const asFetch = (fn: unknown) => fn as typeof fetch;

describe('ApiAuthService', () => {
  const user = { id: 'u1', name: 'Ana', email: 'ana@example.com' };
  const input = { name: 'Ana', email: 'ana@example.com', password: 'longenough' };

  it('posts signup with cookies included and returns the user', async () => {
    const fetchFn = vi.fn(async () => json(201, { user }));
    const auth = new ApiAuthService({ fetch: asFetch(fetchFn) });
    await expect(auth.signup(input)).resolves.toEqual(user);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/auth/signup');
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('include');
  });

  it('maps status codes to error codes', async () => {
    const run = (status: number, call: (a: ApiAuthService) => Promise<unknown>) =>
      call(new ApiAuthService({ fetch: asFetch(async () => json(status, { error: {} })) })).catch(
        (e: AuthError) => e.code,
      );
    expect(await run(409, (a) => a.signup(input))).toBe('EMAIL_TAKEN');
    expect(await run(401, (a) => a.login({ email: 'a@b.co', password: 'x' }))).toBe('INVALID_CREDENTIALS');
    expect(await run(400, (a) => a.signup(input))).toBe('INVALID_INPUT');
    expect(await run(500, (a) => a.signup(input))).toBe('NETWORK');
  });

  it('me() returns null on 401 and the user on 200', async () => {
    expect(await new ApiAuthService({ fetch: asFetch(async () => json(401)) }).me()).toBeNull();
    expect(await new ApiAuthService({ fetch: asFetch(async () => json(200, { user })) }).me()).toEqual(user);
  });

  it('reports NETWORK when fetch rejects', async () => {
    const auth = new ApiAuthService({
      fetch: asFetch(async () => {
        throw new TypeError('offline');
      }),
    });
    await expect(auth.login({ email: 'a@b.co', password: 'x' })).rejects.toMatchObject({ code: 'NETWORK' });
  });

  it('logout posts and accepts 204', async () => {
    const fetchFn = vi.fn(async () => json(204));
    await new ApiAuthService({ fetch: asFetch(fetchFn) }).logout();
    expect((fetchFn.mock.calls[0] as unknown as [string])[0]).toBe('/api/auth/logout');
  });
});
