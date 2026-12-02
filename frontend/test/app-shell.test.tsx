import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { RouterProvider, createMemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { AuthProvider } from '../src/auth/auth-context';
import { MockAuthService } from '../src/auth/mock-auth';
import { MeetingProvider, useMeetingContext } from '../src/meeting/meeting-context';
import AppHomePage from '../src/pages/AppHomePage';
import AppLayout from '../src/pages/app-layout';
import { createAppRouter } from '../src/router';
import type { SetupValues } from '../src/state/settings';
import { FakeWebSocket } from './fake-websocket';
import { startedMessage } from './fixtures';
import { harness, type Harness } from './meeting-harness';
import { memoryStorage } from './memory-storage';

const values: SetupValues = {
  sourceLanguage: 'tr',
  targetLanguage: 'en',
  bidirectional: true,
  mic: true,
  tab: false,
  notesLanguage: null,
};

async function loggedInAuth() {
  const auth = new MockAuthService({ storage: memoryStorage() });
  await auth.signup({ name: 'Ana Kaya', email: 'ana@example.com', password: 'correct horse' });
  return auth;
}

function Starter() {
  const meeting = useMeetingContext();
  return (
    <button type="button" onClick={() => void meeting.start(values)}>
      Start now
    </button>
  );
}

/** Real shell and home page over a harness, plus a tiny button that can start a meeting. */
async function renderShell(h: Harness, path = '/app') {
  const auth = await loggedInAuth();
  const router = createMemoryRouter(
    [
      {
        element: (
          <AuthProvider service={auth}>
            <MeetingProvider services={h.services}>
              <AppLayout />
            </MeetingProvider>
          </AuthProvider>
        ),
        children: [
          {
            path: '/app',
            element: (
              <>
                <AppHomePage />
                <Starter />
              </>
            ),
          },
          { path: '/app/new', element: <Starter /> },
          { path: '/app/meeting/:sessionId', element: <p>meeting route</p> },
        ],
      },
    ],
    { initialEntries: [path] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

async function goLive(router: Awaited<ReturnType<typeof renderShell>>, expectedPath: string) {
  fireEvent.click(await screen.findByRole('button', { name: 'Start now' }));
  await waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
  act(() => FakeWebSocket.last.open());
  act(() => FakeWebSocket.last.receive(startedMessage));
  await waitFor(() => expect(router.state.location.pathname).toBe(expectedPath));
}

beforeEach(() => FakeWebSocket.reset());

describe('app shell and home', () => {
  it('greets the user by first name', async () => {
    await renderShell(harness());
    const heading = await screen.findByRole('heading', { level: 1 });
    expect(heading.textContent).toContain('Ana');
    expect(heading.textContent).not.toContain('Kaya');
  });

  it('links New meeting to /app/new and the logo to /app', async () => {
    await renderShell(harness());
    const link = await screen.findByRole('link', { name: /New meeting/ });
    expect(link.getAttribute('href')).toBe('/app/new');
    expect(screen.getByRole('link', { name: /Minuvo/ }).getAttribute('href')).toBe('/app');
  });

  it('shows an honest empty state for past meetings and no fake rows', async () => {
    await renderShell(harness());
    expect(await screen.findByText('Your past meetings will show up here')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Past meetings' })).queryAllByRole('listitem')).toHaveLength(0);
  });

  it('opens the user menu with name and email and logs out when idle', async () => {
    await renderShell(harness());
    const trigger = await screen.findByRole('button', { name: /Ana Kaya/ });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('ana@example.com')).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Log out' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /Ana Kaya/ })).toBeNull());
  });

  it('Escape closes the user menu and returns focus to its button', async () => {
    await renderShell(harness());
    const trigger = await screen.findByRole('button', { name: /Ana Kaya/ });
    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('Log out while a meeting is live asks first, and Confirm ends the meeting', async () => {
    const router = await renderShell(harness(), '/app/new');
    await goLive(router, '/app/meeting/s1');
    const socket = FakeWebSocket.last;

    fireEvent.click(screen.getByRole('button', { name: /Ana Kaya/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Log out' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'End the meeting?' });
    // Still signed in while the question is open.
    expect(screen.getByRole('button', { name: /Ana Kaya/ })).toBeTruthy();
    expect(socket.jsonSent.some((m) => m.type === 'session.end')).toBe(false);

    fireEvent.click(within(dialog).getByRole('button', { name: 'End meeting' }));
    await waitFor(() => expect(socket.jsonSent.some((m) => m.type === 'session.end')).toBe(true));
    await waitFor(() => expect(screen.queryByRole('button', { name: /Ana Kaya/ })).toBeNull());
  });

  it('Cancel in the leave dialog keeps the user signed in', async () => {
    const router = await renderShell(harness(), '/app/new');
    await goLive(router, '/app/meeting/s1');

    fireEvent.click(screen.getByRole('button', { name: /Ana Kaya/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Log out' }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep meeting' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(screen.getByRole('button', { name: /Ana Kaya/ })).toBeTruthy();
  });

  it('home offers a way back to a meeting that is running', async () => {
    const router = await renderShell(harness(), '/app');
    await goLive(router, '/app');
    const back = await screen.findByRole('link', { name: /Return to meeting/ });
    expect(back.getAttribute('href')).toBe('/app/meeting/s1');
  });

  it('works in the real router: /app renders the home page and the demo badge', async () => {
    const auth = await loggedInAuth();
    const router = createAppRouter({ services: harness().services, auth, initialEntries: ['/app'] });
    render(<RouterProvider router={router} />);
    const heading = await screen.findByRole('heading', { level: 1 });
    expect(heading.textContent).toContain('Ana');
    expect(screen.getByText('Demo accounts')).toBeTruthy();
  });
});
