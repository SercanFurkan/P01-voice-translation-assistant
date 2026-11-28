import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { MockAuthService } from '../src/auth/mock-auth';
import { createAppRouter } from '../src/router';
import { memoryStorage } from './memory-storage';
import { fakeServices } from './meeting-harness';

function setup(path: string, opts: { storage?: Storage | null; seed?: boolean } = {}) {
  const storage = opts.storage === undefined ? memoryStorage() : opts.storage;
  const auth = new MockAuthService({ storage });
  const router = createAppRouter({ services: fakeServices(), auth, initialEntries: [path] });
  render(<RouterProvider router={router} />);
  return { router, auth };
}

async function seedAccount(path: string) {
  const storage = memoryStorage();
  const seed = new MockAuthService({ storage });
  await seed.signup({ name: 'Ana Kaya', email: 'ana@example.com', password: 'correct horse' });
  await seed.logout();
  const auth = new MockAuthService({ storage });
  const router = createAppRouter({ services: fakeServices(), auth, initialEntries: [path] });
  render(<RouterProvider router={router} />);
  return router;
}

describe('SignupPage', () => {
  it('shows inline errors per field on empty submit and focuses the first invalid field', async () => {
    setup('/signup');
    fireEvent.click(await screen.findByRole('button', { name: 'Create account' }));
    const name = screen.getByLabelText('Name');
    expect(name.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByLabelText('Email').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByLabelText('Password').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getAllByRole('alert').length).toBeGreaterThanOrEqual(3);
    expect(document.activeElement).toBe(name);
  });

  it('uses the right autocomplete values and toggles password visibility', async () => {
    setup('/signup');
    const password = (await screen.findByLabelText('Password')) as HTMLInputElement;
    expect(screen.getByLabelText('Name').getAttribute('autocomplete')).toBe('name');
    expect(screen.getByLabelText('Email').getAttribute('autocomplete')).toBe('email');
    expect(password.getAttribute('autocomplete')).toBe('new-password');
    expect(password.type).toBe('password');
    fireEvent.click(screen.getByRole('button', { name: 'Show password' }));
    expect(password.type).toBe('text');
    fireEvent.click(screen.getByRole('button', { name: 'Hide password' }));
    expect(password.type).toBe('password');
  });

  it('shows the Demo accounts badge in mock mode and links the logo home', async () => {
    setup('/signup');
    expect(await screen.findByText('Demo accounts')).toBeTruthy();
    const home = screen.getByRole('link', { name: /minuvo/i });
    expect(home.getAttribute('href')).toBe('/');
  });

  it('creates the account and goes to /app, or to a safe next path', async () => {
    const { router } = setup('/signup?next=%2Fapp%2Fnew');
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Ana Kaya' } });
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'ana@example.com' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'correct horse' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/app/new'));
  });

  it('shows EMAIL_TAKEN with a link to log in', async () => {
    await seedAccount('/signup');
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Ana Two' } });
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: ' Ana@Example.com ' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'another pass' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect(await screen.findByText('An account with this email already exists')).toBeTruthy();
    const link = within(screen.getByText('An account with this email already exists').closest('[role="alert"]') as HTMLElement).getByRole('link', { name: 'Log in' });
    expect(link.getAttribute('href')).toBe('/login');
  });

  it('shows a storage message when accounts cannot be saved', async () => {
    setup('/signup', { storage: null });
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Ana Kaya' } });
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'ana@example.com' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'correct horse' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect(await screen.findByText(/Accounts can't be saved in this browser/)).toBeTruthy();
  });
});

describe('LoginPage', () => {
  it('shows inline errors on empty submit and focuses the email field', async () => {
    setup('/login');
    fireEvent.click(await screen.findByRole('button', { name: 'Log in' }));
    const email = screen.getByLabelText('Email');
    expect(email.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByLabelText('Password').getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(email);
    expect(screen.getByLabelText('Password').getAttribute('autocomplete')).toBe('current-password');
  });

  it('shows the generic message on wrong credentials', async () => {
    await seedAccount('/login');
    fireEvent.change(await screen.findByLabelText('Email'), { target: { value: 'ana@example.com' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'wrong password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
    expect(await screen.findByText('Email or password is incorrect')).toBeTruthy();
  });

  it('goes to next when it starts with /app', async () => {
    const router = await seedAccount('/login?next=%2Fapp%2Fnew');
    fireEvent.change(await screen.findByLabelText('Email'), { target: { value: 'Ana@Example.com' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'correct horse' } });
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/app/new'));
  });

  it('rejects an external next and falls back to /app', async () => {
    const router = await seedAccount('/login?next=https%3A%2F%2Fevil.example');
    fireEvent.change(await screen.findByLabelText('Email'), { target: { value: 'ana@example.com' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'correct horse' } });
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/app'));
  });

  it('shows the Demo accounts badge and a link to sign up', async () => {
    setup('/login');
    expect(await screen.findByText('Demo accounts')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Sign up' }).getAttribute('href')).toBe('/signup');
  });
});

describe('NotFoundPage', () => {
  it('shows a short message and a link home', async () => {
    setup('/nope');
    expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Back to home' }).getAttribute('href')).toBe('/');
  });
});
