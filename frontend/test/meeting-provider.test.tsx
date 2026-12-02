import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Link, Outlet, RouterProvider, createMemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { MeetingProvider, useMeetingContext } from '../src/meeting/meeting-context';
import type { SetupValues } from '../src/state/settings';
import { FakeWebSocket } from './fake-websocket';
import { startedMessage } from './fixtures';
import { harness, type Harness } from './meeting-harness';

const values: SetupValues = {
  sourceLanguage: 'tr',
  targetLanguage: 'en',
  bidirectional: true,
  mic: true,
  tab: false,
  notesLanguage: null,
};

function Layout() {
  return (
    <>
      <nav>
        <Link to="/app">Home</Link>
        <Link to="/app/new">New</Link>
      </nav>
      <Outlet />
    </>
  );
}

function NewPage() {
  const meeting = useMeetingContext();
  return (
    <>
      <p>setup page</p>
      <button type="button" onClick={() => void meeting.start(values)}>
        Start
      </button>
    </>
  );
}

function MeetingPage() {
  const meeting = useMeetingContext();
  return <p>phase: {meeting.state.phase}</p>;
}

function HomePage() {
  const meeting = useMeetingContext();
  return <p>home, phase: {meeting.state.phase}</p>;
}

function renderApp(h: Harness, path = '/app/new') {
  const router = createMemoryRouter(
    [
      {
        path: '/app',
        element: (
          <MeetingProvider services={h.services}>
            <Layout />
          </MeetingProvider>
        ),
        children: [
          { index: true, element: <HomePage /> },
          { path: 'new', element: <NewPage /> },
          { path: 'meeting/:sessionId', element: <MeetingPage /> },
        ],
      },
    ],
    { initialEntries: [path] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

const ws = () => FakeWebSocket.last;

async function goLive(h: Harness) {
  const router = renderApp(h);
  fireEvent.click(screen.getByRole('button', { name: 'Start' }));
  await waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
  return router;
}

beforeEach(() => FakeWebSocket.reset());

describe('MeetingProvider', () => {
  it('throws when the context is used outside the provider', () => {
    function Bad() {
      useMeetingContext();
      return null;
    }
    const spy = console.error;
    console.error = () => {};
    try {
      expect(() => render(<Bad />)).toThrow(/MeetingProvider/);
    } finally {
      console.error = spy;
    }
  });

  it('keeps the URL on /app/new while starting, then moves to the meeting route after session.started', async () => {
    const h = harness();
    const router = await goLive(h);
    expect(router.state.location.pathname).toBe('/app/new');
    act(() => ws().open());
    expect(router.state.location.pathname).toBe('/app/new');
    act(() => ws().receive(startedMessage));
    await waitFor(() => expect(router.state.location.pathname).toBe('/app/meeting/s1'));
    expect(screen.getByText('phase: live')).toBeTruthy();
    // replace: the setup page is not left in the history
    expect(router.state.historyAction).toBe('REPLACE');
  });

  it('asks before leaving a live meeting and Cancel keeps the route', async () => {
    const h = harness();
    const router = await goLive(h);
    act(() => ws().open());
    act(() => ws().receive(startedMessage));
    await waitFor(() => expect(router.state.location.pathname).toBe('/app/meeting/s1'));

    fireEvent.click(screen.getByRole('link', { name: 'Home' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'End the meeting?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep meeting' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(router.state.location.pathname).toBe('/app/meeting/s1');
    expect(ws().jsonSent.some((m) => m.type === 'session.end')).toBe(false);
  });

  it('Confirm ends the meeting, then leaves, without tearing down the socket', async () => {
    const h = harness();
    const router = await goLive(h);
    act(() => ws().open());
    act(() => ws().receive(startedMessage));
    await waitFor(() => expect(router.state.location.pathname).toBe('/app/meeting/s1'));
    const socket = ws();

    fireEvent.click(screen.getByRole('link', { name: 'Home' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'End the meeting?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'End meeting' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/app'));
    expect(socket.jsonSent.some((m) => m.type === 'session.end')).toBe(true);
    // The provider sits above the routes: same socket, still open, meeting finishing in the background.
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(socket.closedWith).toBeNull();
    expect(screen.getByText(/home, phase: ending/)).toBeTruthy();
  });

  it('does not block navigation when no meeting is running', async () => {
    const h = harness();
    const router = renderApp(h);
    fireEvent.click(screen.getByRole('link', { name: 'Home' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/app'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('blocks leaving while starting and Confirm cancels the start', async () => {
    const h = harness();
    const router = await goLive(h);
    fireEvent.click(screen.getByRole('link', { name: 'Home' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'End the meeting?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'End meeting' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/app'));
  });
});
