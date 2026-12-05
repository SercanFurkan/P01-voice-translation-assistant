import { render, screen } from '@testing-library/react';
import { RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { MockAuthService } from '../src/auth/mock-auth';
import { createAppRouter } from '../src/router';
import { memoryStorage } from './memory-storage';
import { fakeServices } from './meeting-harness';

async function renderAt(path: string) {
  const auth = new MockAuthService({ storage: memoryStorage() });
  await auth.signup({ name: 'Ana Kaya', email: 'ana@example.com', password: 'correct horse' });
  const router = createAppRouter({ services: fakeServices(), auth, initialEntries: [path] });
  return render(<RouterProvider router={router} />);
}

describe('router skeleton', () => {
  it('shows the not found page for unknown routes', async () => {
    await renderAt('/does-not-exist');
    expect(screen.getByText('Page not found')).toBeTruthy();
  });

  it('renders the landing placeholder at /', async () => {
    await renderAt('/');
    expect(screen.getByRole('heading', { level: 1 })).toBeTruthy();
  });

  it.each(['/app', '/app/new', '/app/meeting/abc', '/app/meetings', '/app/account'])('renders %s for a logged-in user', async (path) => {
    await renderAt(path);
    expect(await screen.findByRole('heading', { level: 1 })).toBeTruthy();
  });
});
