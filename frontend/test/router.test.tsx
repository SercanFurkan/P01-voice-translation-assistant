import { render, screen } from '@testing-library/react';
import { RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createAppRouter } from '../src/router';
import { fakeServices } from './meeting-harness';

function renderAt(path: string) {
  const router = createAppRouter({ services: fakeServices(), initialEntries: [path] });
  return render(<RouterProvider router={router} />);
}

describe('router skeleton', () => {
  it('shows the not found page for unknown routes', () => {
    renderAt('/does-not-exist');
    expect(screen.getByText('Page not found')).toBeTruthy();
  });

  it('renders the landing placeholder at /', () => {
    renderAt('/');
    expect(screen.getByRole('heading', { level: 1 })).toBeTruthy();
  });

  it.each(['/signup', '/login', '/app', '/app/new', '/app/meeting/abc'])('renders %s', (path) => {
    renderAt(path);
    expect(screen.getByRole('heading', { level: 1 })).toBeTruthy();
  });
});
