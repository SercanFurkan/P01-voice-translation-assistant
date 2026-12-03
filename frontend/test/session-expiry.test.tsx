import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiAuthService } from '../src/auth/api-auth';
import { AuthError } from '../src/auth/auth-service';
import { apiFetch } from '../src/net/http';
import { ApiClient } from '../src/net/api';
import { createPairingApi } from '../src/net/pairing';
import { createAppRouter } from '../src/router';
import { fakeServices } from './meeting-harness';

interface Backend {
  loggedIn: boolean;
  users: Map<string, string>;
  calls: string[];
  /** Next login answers this instead (for error cases). */
  fail?: { status: number; code: string; headers?: Record<string, string> };
}

const USER = { id: 'u1', name: 'Ana Kaya', email: 'ana@example.com' };
const err = (status: number, code: string, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ error: { code, message: 'x', retryable: code === 'RATE_LIMITED' } }), { status, headers });
const ok = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status });

/** In-memory stand-in for the backend routes of §14.1; the session is a boolean. */
function installBackend(initial: Partial<Backend> = {}): Backend {
  const b: Backend = { loggedIn: false, users: new Map(), calls: [], ...initial };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const path = input.split('?')[0];
      b.calls.push(`${init?.method ?? 'GET'} ${path}`);
      if (path === '/api/auth/me') return b.loggedIn ? ok(200, { user: USER }) : err(401, 'UNAUTHENTICATED');
      if (path === '/api/auth/logout') {
        b.loggedIn = false;
        return ok(204);
      }
      if (path === '/api/auth/signup' || path === '/api/auth/login') {
        if (b.fail) return err(b.fail.status, b.fail.code, b.fail.headers);
        const body = JSON.parse(init!.body as string) as { email: string; password: string };
        if (path === '/api/auth/signup') {
          if (b.users.has(body.email)) return err(409, 'EMAIL_TAKEN');
          b.users.set(body.email, body.password);
        } else if (b.users.get(body.email) !== body.password) return err(401, 'INVALID_CREDENTIALS');
        b.loggedIn = true;
        return ok(path === '/api/auth/signup' ? 201 : 200, { user: USER });
      }
      if (b.loggedIn) return ok(200, { id: 'x' });
      return err(401, 'UNAUTHENTICATED');
    }),
  );
  return b;
}

function mount(path: string) {
  const router = createAppRouter({
    services: fakeServices(),
    auth: new ApiAuthService(),
    authMode: 'api',
    initialEntries: [path],
  });
  render(<RouterProvider router={router} />);
  return router;
}

const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

afterEach(() => vi.unstubAllGlobals());

describe('api auth flows through the real endpoints', () => {
  it('signup creates the account and lands in the app', async () => {
    const b = installBackend();
    const router = mount('/signup');
    await screen.findByRole('button', { name: 'Create account' });
    fill('Name', 'Ana Kaya');
    fill('Email', 'ana@example.com');
    fill('Password', 'correct horse');
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/app'));
    expect(b.calls).toContain('POST /api/auth/signup');
  });

  it('login works and logout returns to the public site', async () => {
    const b = installBackend({ users: new Map([['ana@example.com', 'correct horse']]) });
    const router = mount('/login');
    await screen.findByRole('button', { name: 'Log in' });
    fill('Email', 'ana@example.com');
    fill('Password', 'correct horse');
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/app'));
    fireEvent.click(await screen.findByRole('button', { name: /Ana Kaya/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Log out' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(b.calls).toContain('POST /api/auth/logout');
    expect(b.loggedIn).toBe(false);
  });

  it('wrong password shows its own message and does not redirect as an expired session', async () => {
    installBackend({ users: new Map([['ana@example.com', 'correct horse']]) });
    const router = mount('/login');
    await screen.findByRole('button', { name: 'Log in' });
    fill('Email', 'ana@example.com');
    fill('Password', 'wrong password');
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Email or password is incorrect');
    expect(router.state.location.pathname).toBe('/login');
    expect(router.state.location.search).toBe('');
  });

  it('email taken is flagged on the signup form', async () => {
    installBackend({ users: new Map([['ana@example.com', 'x']]) });
    mount('/signup');
    await screen.findByRole('button', { name: 'Create account' });
    fill('Name', 'Ana');
    fill('Email', 'ana@example.com');
    fill('Password', 'correct horse');
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect((await screen.findAllByText('An account with this email already exists')).length).toBeGreaterThan(0);
  });

  it('rate limit shows the wait from Retry-After', async () => {
    installBackend({ fail: { status: 429, code: 'RATE_LIMITED', headers: { 'retry-after': '45' } } });
    mount('/login');
    await screen.findByRole('button', { name: 'Log in' });
    fill('Email', 'ana@example.com');
    fill('Password', 'whatever1');
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Too many attempts. Try again in 45 seconds');
  });
});

describe('ApiAuthService error codes', () => {
  const run = (status: number, code: string, headers?: Record<string, string>) => {
    installBackend({ fail: { status, code, headers } });
    return new ApiAuthService().login({ email: 'a@b.co', password: 'x' }).catch((e: AuthError) => e);
  };

  it('maps each backend code to its own message', async () => {
    expect(await run(429, 'RATE_LIMITED')).toMatchObject({ code: 'RATE_LIMITED', message: 'Too many attempts. Wait a moment and try again' });
    expect(await run(401, 'INVALID_CREDENTIALS')).toMatchObject({ code: 'INVALID_CREDENTIALS', message: 'Email or password is incorrect' });
    expect(await run(409, 'EMAIL_TAKEN')).toMatchObject({ code: 'EMAIL_TAKEN', field: 'email' });
    expect(await run(401, 'UNAUTHENTICATED')).toMatchObject({ code: 'UNAUTHENTICATED', message: 'Your session has ended. Log in again' });
    expect(await run(500, 'INTERNAL_ERROR')).toMatchObject({ code: 'NETWORK' });
  });
});

describe('expired session', () => {
  it('a 401 from a REST call sends the user to /login?next=<route> and login returns there', async () => {
    const b = installBackend({ loggedIn: true, users: new Map([['ana@example.com', 'correct horse']]) });
    const router = mount('/app/pair?id=pair-1');
    await screen.findByRole('heading', { name: 'Connect the extension' });

    b.loggedIn = false; // the server forgot the session
    await expect(new ApiClient().getSession('s1')).rejects.toMatchObject({ status: 401 });

    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(router.state.location.search).toBe('?next=%2Fapp%2Fpair%3Fid%3Dpair-1');

    await screen.findByRole('button', { name: 'Log in' });
    fill('Email', 'ana@example.com');
    fill('Password', 'correct horse');
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/app/pair'));
    expect(router.state.location.search).toBe('?id=pair-1');
  });

  it('a 401 from the pairing claim triggers the same redirect', async () => {
    const b = installBackend({ loggedIn: true });
    const router = mount('/app/pair?id=pair-1');
    await screen.findByRole('heading', { name: 'Connect the extension' });
    b.loggedIn = false;
    await expect(createPairingApi().claim('pair-1', 'K7M2QX')).resolves.toEqual({ ok: false, reason: 'unauthenticated' });
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
  });

  it('a 401 for a request that began before a re-login does not log the new session out', async () => {
    const b = installBackend({ loggedIn: true, users: new Map([['ana@example.com', 'correct horse']]) });
    const router = mount('/app');
    await screen.findByRole('button', { name: /Ana Kaya/ });
    // A slow request starts under the old session ...
    let release!: (r: Response) => void;
    const slow = new Promise<Response>((resolve) => (release = resolve));
    const inner = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn((input: string, init?: RequestInit) => (input === '/api/slow' ? slow : inner(input, init))));
    const pending = apiFetch('/api/slow');
    // ... the user logs in again (epoch bump) ...
    const { bumpAuthEpoch } = await import('../src/net/http');
    bumpAuthEpoch();
    // ... and the old request finally answers 401.
    release(err(401, 'UNAUTHENTICATED'));
    await pending;
    await new Promise((r) => setTimeout(r, 20));
    expect(router.state.location.pathname).toBe('/app');
    expect(b.loggedIn).toBe(true);
    // A request started after the bump still logs out.
    b.loggedIn = false;
    await apiFetch('/api/sessions/s1');
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
  });

  it('401 answers of the auth endpoints themselves do not redirect', async () => {
    installBackend();
    const auth = new ApiAuthService();
    await expect(auth.me()).resolves.toBeNull();
    await expect(auth.login({ email: 'a@b.co', password: 'x' })).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });
  });
});
