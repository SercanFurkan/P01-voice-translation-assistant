import { render, screen, waitFor } from '@testing-library/react';
import { RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { MockAuthService } from '../src/auth/mock-auth';
import { safeNextPath } from '../src/auth/require-auth';
import { createAppRouter } from '../src/router';
import { memoryStorage } from './memory-storage';
import { fakeServices } from './meeting-harness';

async function renderAt(path: string, loggedIn: boolean) {
  const auth = new MockAuthService({ storage: memoryStorage() });
  if (loggedIn) await auth.signup({ name: 'Ana Kaya', email: 'ana@example.com', password: 'correct horse' });
  const router = createAppRouter({ services: fakeServices(), auth, initialEntries: [path] });
  render(<RouterProvider router={router} />);
  return router;
}

describe('route guard', () => {
  it('sends a logged-out visitor to /login with the encoded next path', async () => {
    const router = await renderAt('/app/meeting/abc?x=1', false);
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(router.state.location.search).toBe('?next=%2Fapp%2Fmeeting%2Fabc%3Fx%3D1');
    expect(await screen.findByRole('heading', { level: 1 })).toBeTruthy();
  });

  it('lets a logged-in user into /app', async () => {
    const router = await renderAt('/app', true);
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toBeTruthy());
    expect(router.state.location.pathname).toBe('/app');
  });

  it('sends a logged-in user away from /login to /app', async () => {
    const router = await renderAt('/login', true);
    await waitFor(() => expect(router.state.location.pathname).toBe('/app'));
  });

  it('sends a logged-in user away from /signup to /app', async () => {
    const router = await renderAt('/signup', true);
    await waitFor(() => expect(router.state.location.pathname).toBe('/app'));
  });

  it('keeps logged-out visitors on public pages', async () => {
    const router = await renderAt('/login', false);
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toBeTruthy());
    expect(router.state.location.pathname).toBe('/login');
  });
});

describe('safeNextPath', () => {
  it('only accepts same-origin /app paths', () => {
    expect(safeNextPath('/app/meeting/abc?x=1')).toBe('/app/meeting/abc?x=1');
    expect(safeNextPath('/app')).toBe('/app');
    expect(safeNextPath('https://evil.example')).toBe('/app');
    expect(safeNextPath('//evil.example/app')).toBe('/app');
    expect(safeNextPath('/application')).toBe('/app');
    expect(safeNextPath('/app\\..\\evil')).toBe('/app');
    expect(safeNextPath(null)).toBe('/app');
  });
});
