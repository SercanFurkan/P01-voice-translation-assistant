import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MeetingProvider } from '../src/meeting/meeting-context';
import MeetingPage from '../src/pages/MeetingPage';
import SetupPage from '../src/pages/SetupPage';
import { FakeWebSocket } from './fake-websocket';
import { downloads, notes, pendingInfo, readyInfo, segment, sessionConfig, startedMessage } from './fixtures';
import { harness, type Harness } from './meeting-harness';

function renderRoutes(h: Harness, path: string) {
  const router = createMemoryRouter(
    [
      {
        path: '/app',
        element: (
          <MeetingProvider services={h.services}>
            <Outlet />
          </MeetingProvider>
        ),
        children: [
          { path: 'new', element: <SetupPage /> },
          { path: 'meeting/:sessionId', element: <MeetingPage /> },
        ],
      },
    ],
    { initialEntries: [path] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

beforeEach(() => {
  FakeWebSocket.reset();
  localStorage.clear();
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
});
const originalScroll = Element.prototype.scrollIntoView;
afterEach(() => {
  vi.restoreAllMocks();
  Element.prototype.scrollIntoView = originalScroll;
});

describe('a search hit opening a meeting at a segment', () => {
  it('opens the transcript and scrolls to the sentence when its lines are loaded', async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const h = harness();
    const router = renderRoutes(h, '/app/new');
    const start = await screen.findByRole('button', { name: /Start meeting/ });
    await waitFor(() => expect((start as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(start);
    await waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    const socket = FakeWebSocket.last;
    act(() => socket.open());
    act(() => socket.receive(startedMessage));
    await waitFor(() => expect(router.state.location.pathname).toBe('/app/meeting/s1'));
    for (const i of [0, 1, 2]) {
      act(() => socket.receive({ type: 'transcript.final', segment: segment(i, { text: `line ${i}` }) }));
    }
    act(() =>
      socket.receive({
        type: 'session.ended',
        sessionId: 's1',
        endedAt: '2026-11-20T14:30:00.000Z',
        durationMs: 65_000,
        segmentCount: 3,
        reason: 'user',
        downloads,
        notes: pendingInfo,
      }),
    );
    await screen.findByRole('heading', { level: 1, name: 'Meeting finished' });
    const details = screen.getByText('Meeting transcript').closest('details')!;
    expect(details.open).toBe(false);

    await act(async () => {
      await router.navigate('/app/meeting/s1?segment=seg-000002&t=3000');
    });
    await waitFor(() => expect(details.open).toBe(true));
    await waitFor(() => expect(scroll).toHaveBeenCalledTimes(1));
    const target = details.querySelector('[data-target="true"]');
    expect(target?.getAttribute('data-segment-id')).toBe('seg-000002');
    expect(target?.textContent).toContain('line 1');
    expect(screen.queryByText(/Your search match is at/)).toBeNull();
    // Leaving the hit removes the marker again.
    await act(async () => {
      await router.navigate('/app/meeting/s1');
    });
    await waitFor(() => expect(details.querySelector('[data-target]')).toBeNull());
  });

  it('explains where the sentence is when the meeting was reopened without its lines', async () => {
    const h = harness();
    h.api.getSession.mockResolvedValue({
      sessionId: 's1', state: 'ended', config: sessionConfig, startedAt: '2026-11-20T14:00:00.000Z',
      endedAt: '2026-11-20T14:30:00.000Z', durationMs: 1_800_000, segmentCount: 12, notes: readyInfo, downloads,
    });
    h.api.getNotes.mockResolvedValue({ notes: readyInfo, finalNotes: [notes], liveNotes: null });
    renderRoutes(h, '/app/meeting/s1?segment=seg-000004&t=95000');
    const note = await screen.findByText(/Your search match is at/);
    expect(note.textContent).toContain('at 01:35 in the transcript');
    expect(note.textContent).toContain('download the transcript');
  });

  it('shows no such note for a plain link without a segment', async () => {
    const h = harness();
    h.api.getSession.mockResolvedValue({
      sessionId: 's1', state: 'ended', config: sessionConfig, startedAt: '2026-11-20T14:00:00.000Z',
      endedAt: '2026-11-20T14:30:00.000Z', durationMs: 1_800_000, segmentCount: 12, notes: readyInfo, downloads,
    });
    h.api.getNotes.mockResolvedValue({ notes: readyInfo, finalNotes: [notes], liveNotes: null });
    renderRoutes(h, '/app/meeting/s1');
    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByText(/Your search match is at/)).toBeNull();
  });

  describe('a reopened meeting with rows from the server', () => {
    const reopen = (path: string, rows = [0, 1, 2, 3].map((i) => segment(i, { text: `line ${i}` }))) => {
      const scroll = vi.fn();
      Element.prototype.scrollIntoView = scroll;
      const h = harness();
      h.api.getSession.mockResolvedValue({
        sessionId: 's1', state: 'ended', config: sessionConfig, startedAt: '2026-11-20T14:00:00.000Z',
        endedAt: '2026-11-20T14:30:00.000Z', durationMs: 1_800_000, segmentCount: rows.length, notes: readyInfo, downloads,
      });
      h.api.getNotes.mockResolvedValue({ notes: readyInfo, finalNotes: [notes], liveNotes: null });
      h.api.getSegments.mockResolvedValue({ segments: rows });
      renderRoutes(h, path);
      return scroll;
    };

    it('shows the rows, opens the transcript, marks and scrolls to the hit', async () => {
      const scroll = reopen('/app/meeting/s1?segment=seg-000003&t=6000');
      await screen.findByRole('heading', { level: 1 });
      const details = (await screen.findByText('Meeting transcript')).closest('details')!;
      await waitFor(() => expect(details.open).toBe(true));
      await waitFor(() => expect(scroll).toHaveBeenCalledTimes(1));
      expect(details.querySelectorAll('[data-segment-id]')).toHaveLength(4);
      const target = details.querySelector('[data-target="true"]');
      expect(target?.getAttribute('data-segment-id')).toBe('seg-000003');
      expect(target?.textContent).toContain('line 2');
      expect(screen.queryByText(/Your search match is at/)).toBeNull();
    });

    it('lists the rows without a target and leaves the transcript closed', async () => {
      reopen('/app/meeting/s1');
      const details = (await screen.findByText('Meeting transcript')).closest('details')!;
      expect(details.querySelectorAll('[data-segment-id]')).toHaveLength(4);
      expect(details.open).toBe(false);
      expect(details.querySelector('[data-target]')).toBeNull();
    });

    it('shows the position note when the hit is not among the rows', async () => {
      reopen('/app/meeting/s1?segment=seg-000099&t=95000');
      const note = await screen.findByText(/Your search match is at/);
      expect(note.textContent).toContain('at 01:35 in the transcript');
    });
  });
});
