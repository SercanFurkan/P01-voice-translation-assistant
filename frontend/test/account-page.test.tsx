import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MockAuthService } from '../src/auth/mock-auth';
import { MeetingsApiError, type MeetingsApi } from '../src/meetings/meetings-api';
import { MockMeetingsApi } from '../src/meetings/mock-meetings';
import { createAppRouter } from '../src/router';
import { memoryStorage } from './memory-storage';
import { fakeServices } from './meeting-harness';

function spied() {
  const base = new MockMeetingsApi({ password: 'correct horse' });
  return {
    list: vi.fn(base.list.bind(base)),
    search: vi.fn(base.search.bind(base)),
    rename: vi.fn(base.rename.bind(base)),
    remove: vi.fn(base.remove.bind(base)),
    deleteAccount: vi.fn(base.deleteAccount.bind(base)),
    exportAccount: vi.fn(base.exportAccount.bind(base)),
  } satisfies MeetingsApi;
}

async function renderAccount(api: MeetingsApi) {
  const auth = new MockAuthService({ storage: memoryStorage() });
  await auth.signup({ name: 'Ana Kaya', email: 'ana@example.com', password: 'correct horse' });
  const services = fakeServices();
  services.meetings = api;
  const router = createAppRouter({ services, auth, initialEntries: ['/app/account'] });
  render(<RouterProvider router={router} />);
  await screen.findByRole('heading', { level: 1, name: 'Account and data' });
  return { router, auth };
}

const fail = (status: number, code: string, message = 'x', retryAfter?: number) =>
  new MeetingsApiError({ code: code as never, message, retryable: status >= 500 }, status, retryAfter);

const openDialog = () => {
  fireEvent.click(screen.getByRole('button', { name: 'Delete account' }));
  return screen.getByRole('alertdialog');
};
const fillAndConfirm = (dialog: HTMLElement, password: string, tick = true) => {
  fireEvent.change(within(dialog).getByLabelText('Your password'), { target: { value: password } });
  if (tick) fireEvent.click(within(dialog).getByRole('checkbox'));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Delete account for good' }));
};

beforeEach(() => {
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  URL.createObjectURL = vi.fn(() => 'blob:x');
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => vi.restoreAllMocks());

describe('account export', () => {
  it('downloads the file the server sent under its own name', async () => {
    const api = spied();
    api.exportAccount.mockResolvedValueOnce({ blob: new Blob(['{}']), filename: 'minuvo-export-2026-01-05.json' });
    const names: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download);
    });
    await renderAccount(api);
    fireEvent.click(screen.getByRole('button', { name: 'Export all data' }));
    expect(await screen.findByText('Your export was downloaded.')).toBeTruthy();
    expect(names).toEqual(['minuvo-export-2026-01-05.json']);
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
    // The object URL stays valid long enough for slow browsers to start the download.
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
  });

  it('shows progress and ignores a second click while it runs', async () => {
    const api = spied();
    let release!: () => void;
    api.exportAccount.mockImplementationOnce(() => new Promise((r) => (release = () => r({ blob: new Blob(['{}']), filename: 'a.json' }))));
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    await renderAccount(api);
    const button = screen.getByRole('button', { name: 'Export all data' });
    fireEvent.click(button);
    expect(await screen.findByRole('button', { name: 'Preparing the file...' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Preparing the file...' }));
    release();
    await screen.findByText('Your export was downloaded.');
    expect(api.exportAccount).toHaveBeenCalledTimes(1);
  });

  it('says an export is already running on 429 and uses Retry-After', async () => {
    const api = spied();
    api.exportAccount.mockRejectedValueOnce(fail(429, 'RATE_LIMITED', 'x', 5));
    await renderAccount(api);
    fireEvent.click(screen.getByRole('button', { name: 'Export all data' }));
    expect((await screen.findByRole('alert')).textContent).toBe('An export is already running. Try again in 5 seconds.');
  });

  it.each([
    [503, 'does not keep accounts and meetings'],
    [0, 'Could not reach the server'],
    [500, 'The export did not work'],
  ])('shows a clear message for status %i', async (status, text) => {
    const api = spied();
    api.exportAccount.mockRejectedValueOnce(fail(status, status === 0 ? 'CONNECTION_LOST' : 'INTERNAL_ERROR'));
    await renderAccount(api);
    fireEvent.click(screen.getByRole('button', { name: 'Export all data' }));
    expect((await screen.findByRole('alert')).textContent).toContain(text);
  });
});

describe('account deletion', () => {
  it('needs the checkbox before it can be confirmed, and Keep my account closes it', async () => {
    const api = spied();
    await renderAccount(api);
    const dialog = openDialog();
    const confirm = within(dialog).getByRole('button', { name: 'Delete account for good' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('Your password'), { target: { value: 'correct horse' } });
    expect(confirm.disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep my account' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(api.deleteAccount).not.toHaveBeenCalled();
  });

  it('asks for the password when it is empty', async () => {
    const api = spied();
    await renderAccount(api);
    const dialog = openDialog();
    fillAndConfirm(dialog, '');
    expect((await screen.findByRole('alert')).textContent).toContain('Enter your password');
    expect(api.deleteAccount).not.toHaveBeenCalled();
  });

  it('shows a wrong password (403) on the field and keeps the account', async () => {
    const api = spied();
    await renderAccount(api);
    const dialog = openDialog();
    fillAndConfirm(dialog, 'nope');
    expect((await within(dialog).findByRole('alert')).textContent).toContain('That password is not right');
    expect(api.deleteAccount).toHaveBeenCalledWith('nope');
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Welcome back' })).toBeNull();
  });

  it('explains a running meeting or a deletion in progress with one neutral 409 text', async () => {
    const api = spied();
    api.deleteAccount.mockRejectedValueOnce(fail(409, 'INVALID_STATE', 'End your running meeting first.'));
    api.deleteAccount.mockRejectedValueOnce(fail(409, 'INVALID_STATE', 'Account deletion already in progress.'));
    await renderAccount(api);
    const dialog = openDialog();
    fillAndConfirm(dialog, 'correct horse');
    const text = 'End your running meeting first, or wait for a deletion already in progress to finish.';
    expect((await within(dialog).findByRole('alert')).textContent).toBe(text);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete account for good' }));
    await waitFor(() => expect(api.deleteAccount).toHaveBeenCalledTimes(2));
    expect(within(dialog).getByRole('alert').textContent).toBe(text);
  });

  it('tells the user when to retry after a 429', async () => {
    const api = spied();
    api.deleteAccount.mockRejectedValueOnce(fail(429, 'RATE_LIMITED', 'x', 90));
    await renderAccount(api);
    const dialog = openDialog();
    fillAndConfirm(dialog, 'correct horse');
    expect((await within(dialog).findByRole('alert')).textContent).toBe('Too many attempts. Try again in 2 minutes.');
  });

  it('logs the user out and leaves /app after a successful deletion', async () => {
    const api = spied();
    const { router, auth } = await renderAccount(api);
    const dialog = openDialog();
    fillAndConfirm(dialog, 'correct horse');
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    // Demo accounts live in storage: the session must be gone after a reload too.
    await waitFor(async () => expect(await auth.me()).toBeNull());
    expect(api.deleteAccount).toHaveBeenCalledWith('correct horse');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    // Logged out: the app area sends the user to the login page.
    await router.navigate('/app/meetings');
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
  });

  it('never logs the password', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
    const api = spied();
    await renderAccount(api);
    const dialog = openDialog();
    fillAndConfirm(dialog, 'sifre-gizli-123');
    await within(dialog).findByRole('alert');
    const logged = spies.flatMap((s) => s.mock.calls).flat().map(String).join('\n');
    expect(logged).not.toContain('sifre-gizli-123');
  });
});
