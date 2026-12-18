import { act, render, screen } from '@testing-library/react';
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionInfoResponse } from '@p01/shared';
import { ApiError } from '../src/net/api';
import { MeetingProvider } from '../src/meeting/meeting-context';
import MeetingPage from '../src/pages/MeetingPage';
import { downloads, notes, readyInfo, segment, sessionConfig, speaker } from './fixtures';
import { harness, type Harness } from './meeting-harness';

const info = (state: SessionInfoResponse['state']): SessionInfoResponse => ({
  sessionId: 's9',
  state,
  config: sessionConfig,
  startedAt: '2026-11-20T14:00:00.000Z',
  endedAt: state === 'ended' ? '2026-11-20T14:30:00.000Z' : null,
  durationMs: 0,
  segmentCount: 0,
  notes: readyInfo,
  downloads,
});

const row = (index: number, text: string, translated: string) =>
  segment(index, {
    text,
    speakerId: 'spk-1',
    translation: { status: 'final', language: 'en', text: translated },
  });

function open(h: Harness) {
  const router = createMemoryRouter(
    [
      {
        path: '/app',
        element: (
          <MeetingProvider services={h.services}>
            <Outlet />
          </MeetingProvider>
        ),
        children: [{ path: 'meeting/:sessionId', element: <MeetingPage /> }],
      },
    ],
    { initialEntries: ['/app/meeting/s9'] },
  );
  return render(<RouterProvider router={router} />);
}

async function tick(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function running(): Harness {
  const h = harness();
  h.api.getSession.mockResolvedValue(info('active'));
  h.api.getNotes.mockResolvedValue({ notes: readyInfo, finalNotes: [], liveNotes: null });
  h.api.getSegments.mockResolvedValue({ segments: [] });
  h.speakersApi.list.mockResolvedValue([speaker(1, { displayName: 'Ayse' })]);
  return h;
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('Following a meeting that runs in the extension', () => {
  it('shows the following view with a waiting state while there are no rows', async () => {
    const h = running();
    open(h);
    await tick(0);
    expect(screen.getByText('Live in the Minuvo extension')).toBeTruthy();
    expect(screen.getByText('Waiting for the first sentence')).toBeTruthy();
  });

  it('shows the calm extension message when the server has no rows route', async () => {
    const h = running();
    h.api.getSegments.mockRejectedValue(new ApiError({ code: 'NOT_FOUND', message: 'x', retryable: false }, 404));
    open(h);
    await tick(0);
    expect(screen.getByText('Your meeting is running in the extension')).toBeTruthy();
    expect(screen.getByText(/notes will appear here when it ends/i)).toBeTruthy();
  });

  it('polls the rows every 2 s and renders text, translation and speaker names', async () => {
    const h = running();
    open(h);
    await tick(0);
    h.api.getSegments.mockResolvedValue({ segments: [row(0, 'Merhaba dunya', 'Hello world')] });
    await tick(2000);
    expect(screen.getByText('Merhaba dunya')).toBeTruthy();
    expect(screen.getByText('Hello world')).toBeTruthy();
    expect(screen.getAllByText('Ayse').length).toBeGreaterThan(0);

    h.api.getSegments.mockResolvedValue({
      segments: [row(0, 'Merhaba dunya', 'Hello world'), row(1, 'Nasilsin', 'How are you')],
    });
    await tick(2000);
    expect(screen.getByText('How are you')).toBeTruthy();
  });

  it('switches to the ended view with the notes when the session ends', async () => {
    const h = running();
    open(h);
    await tick(0);
    h.api.getSession.mockResolvedValue(info('ended'));
    h.api.getNotes.mockResolvedValue({ notes: readyInfo, finalNotes: [notes], liveNotes: null });
    await tick(3000);
    await tick(0);
    expect(screen.getByRole('heading', { level: 1, name: 'Meeting finished' })).toBeTruthy();
    expect(screen.queryByText('Live in the Minuvo extension')).toBeNull();
  });

  it('shows not found when the meeting disappears', async () => {
    const h = running();
    open(h);
    await tick(0);
    h.api.getSession.mockRejectedValue(new ApiError({ code: 'NOT_FOUND', message: 'x', retryable: false }, 404));
    await tick(3000);
    expect(screen.getByRole('heading', { name: 'Meeting not found' })).toBeTruthy();
  });

  it('keeps following and says so when the server cannot be reached', async () => {
    const h = running();
    open(h);
    await tick(0);
    h.api.getSession.mockRejectedValue(new Error('offline'));
    await tick(3000);
    expect(screen.getByText(/Cannot reach the server/)).toBeTruthy();
    expect(screen.getByText('Live in the Minuvo extension')).toBeTruthy();
    h.api.getSession.mockResolvedValue(info('active'));
    await tick(3000);
    expect(screen.queryByText(/Cannot reach the server/)).toBeNull();
  });

  it('stops polling on unmount', async () => {
    const h = running();
    const view = open(h);
    await tick(0);
    view.unmount();
    const segments = h.api.getSegments.mock.calls.length;
    const status = h.api.getSession.mock.calls.length;
    await tick(10_000);
    expect(h.api.getSegments.mock.calls.length).toBe(segments);
    expect(h.api.getSession.mock.calls.length).toBe(status);
  });

  it('does not poll while the page is hidden and resumes when it is shown', async () => {
    const h = running();
    open(h);
    await tick(0);
    let visibility: DocumentVisibilityState = 'hidden';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
    document.dispatchEvent(new Event('visibilitychange'));
    const before = h.api.getSegments.mock.calls.length;
    await tick(10_000);
    expect(h.api.getSegments.mock.calls.length).toBe(before);
    visibility = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    await tick(0);
    expect(h.api.getSegments.mock.calls.length).toBe(before + 1);
    vi.restoreAllMocks();
  });
});
