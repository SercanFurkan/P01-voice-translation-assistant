import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LANGUAGES } from '@p01/shared';
import { ApiError } from '../src/net/api';
import { MeetingProvider, useMeetingContext } from '../src/meeting/meeting-context';
import { TranscriptStream, type TranscriptStreamProps } from '../src/meeting/live/TranscriptStream';
import MeetingPage from '../src/pages/MeetingPage';
import type { SetupValues } from '../src/state/settings';
import { FakeWebSocket } from './fake-websocket';
import { downloads, liveNotes, notes, readyInfo, segment, sessionConfig, startedMessage } from './fixtures';
import { harness, type Harness } from './meeting-harness';

const values: SetupValues = {
  sourceLanguage: 'tr',
  targetLanguage: 'en',
  bidirectional: true,
  mic: true,
  tab: false,
  notesLanguage: null,
};

function Starter({ tab = false }: { tab?: boolean }) {
  const meeting = useMeetingContext();
  return (
    <button type="button" onClick={() => void meeting.start({ ...values, tab })}>
      Start now
    </button>
  );
}

function renderRoutes(h: Harness, path: string, tab = false) {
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
          { index: true, element: <p>home</p> },
          { path: 'new', element: <Starter tab={tab} /> },
          { path: 'meeting/:sessionId', element: <MeetingPage /> },
        ],
      },
    ],
    { initialEntries: [path] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

async function goLive(h: Harness, tab = false) {
  const router = renderRoutes(h, '/app/new', tab);
  fireEvent.click(screen.getByRole('button', { name: 'Start now' }));
  await waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
  act(() => FakeWebSocket.last.open());
  act(() => FakeWebSocket.last.receive(startedMessage));
  await waitFor(() => expect(router.state.location.pathname).toBe('/app/meeting/s1'));
  return { router, socket: FakeWebSocket.last };
}

const done = (text: string) => ({ status: 'done' as const, language: 'en' as const, text });

beforeEach(() => {
  FakeWebSocket.reset();
  localStorage.clear();
});

/* ---------------- TranscriptStream ---------------- */

const base: TranscriptStreamProps = {
  segments: [],
  partial: null,
  draft: null,
  gaps: [],
  languages: LANGUAGES,
  session: { sourceLanguage: 'tr', targetLanguage: 'en', bidirectional: true },
  mode: 'live',
};

function setScroll(el: HTMLElement, m: { scrollHeight: number; clientHeight: number; scrollTop: number }) {
  for (const [key, value] of Object.entries(m)) {
    Object.defineProperty(el, key, { value, writable: true, configurable: true });
  }
}

describe('TranscriptStream', () => {
  it('shows a waiting state while empty', () => {
    render(<TranscriptStream {...base} />);
    expect(screen.getByText('Waiting for speech')).toBeTruthy();
  });

  it('renders a final segment with the original first and the translation after it', () => {
    render(
      <TranscriptStream
        {...base}
        segments={[segment(0, { text: 'Merhaba herkese', startMs: 65_000, translation: done('Hello everyone') })]}
      />,
    );
    const original = screen.getByText('Merhaba herkese');
    const translation = screen.getByText('Hello everyone');
    expect(original.getAttribute('lang')).toBe('tr');
    expect(translation.getAttribute('lang')).toBe('en');
    expect(original.compareDocumentPosition(translation) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText('01:05')).toBeTruthy();
    expect(original.closest('[data-state]')?.getAttribute('data-state')).toBe('final');
  });

  it('marks the open partial as a draft and keeps finals normal', () => {
    render(
      <TranscriptStream
        {...base}
        segments={[segment(0, { text: 'Bitti', translation: done('Done') })]}
        partial={{ segmentId: 'seg-000009', revision: 1, text: 'yarım cümle', language: 'tr', startMs: 9000 }}
      />,
    );
    expect(screen.getByText('yarım cümle').closest('[data-state]')?.getAttribute('data-state')).toBe('partial');
    expect(screen.getByText('Bitti').closest('[data-state]')?.getAttribute('data-state')).toBe('final');
    expect(screen.getByText('Will be translated when the sentence ends')).toBeTruthy();
  });

  it('shows a greyed translation draft for the open partial', () => {
    render(
      <TranscriptStream
        {...base}
        partial={{ segmentId: 'seg-000002', revision: 2, text: 'yarım', language: 'tr', startMs: 0 }}
        draft={{ segmentId: 'seg-000002', revision: 2, language: 'en', text: 'half a sen' }}
      />,
    );
    expect(screen.getByText('half a sen').closest('[data-draft="true"]')).toBeTruthy();
  });

  it('pending translation shows a progress label, streaming one is marked as a draft', () => {
    render(
      <TranscriptStream
        {...base}
        segments={[segment(0), segment(1, { translation: { status: 'streaming', language: 'en', text: 'Hel' } })]}
      />,
    );
    expect(screen.getByText('Translating...')).toBeTruthy();
    expect(screen.getByText('Hel').closest('[data-state]')?.textContent).toContain('Draft');
  });

  it('failed translation keeps the original and offers Retry', () => {
    const onRetry = vi.fn();
    render(
      <TranscriptStream
        {...base}
        onRetryTranslation={onRetry}
        segments={[
          segment(0, {
            text: 'Orijinal metin',
            translation: {
              status: 'failed',
              language: 'en',
              text: null,
              error: { code: 'TRANSLATION_TIMEOUT', message: 'x', retryable: true },
            },
          }),
        ]}
      />,
    );
    expect(screen.getByText('Orijinal metin')).toBeTruthy();
    expect(screen.getByText('Translation unavailable')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Retry/ }));
    expect(onRetry).toHaveBeenCalledWith('seg-000001');
  });

  it('a refused translation cannot be retried', () => {
    render(
      <TranscriptStream
        {...base}
        onRetryTranslation={() => {}}
        segments={[
          segment(0, {
            translation: {
              status: 'failed',
              language: 'en',
              text: null,
              error: { code: 'TRANSLATION_REFUSED', message: 'x', retryable: false },
            },
          }),
        ]}
      />,
    );
    expect(screen.queryByRole('button', { name: /Retry/ })).toBeNull();
  });

  it('shows audio gaps between segments', () => {
    render(
      <TranscriptStream
        {...base}
        segments={[segment(0, { translation: done('x') })]}
        gaps={[{ id: 'gap-1', afterSegmentId: 'seg-000001', durationMs: 4000 }]}
      />,
    );
    expect(screen.getByRole('separator', { name: /Audio gap/ }).textContent).toContain('About 4 s of audio was lost.');
  });

  it('shows Jump to latest after scrolling up, and jumping resumes following', () => {
    const { rerender } = render(<TranscriptStream {...base} segments={[segment(0, { translation: done('a') })]} />);
    const log = screen.getByRole('log');
    setScroll(log, { scrollHeight: 1000, clientHeight: 300, scrollTop: 700 });
    fireEvent.scroll(log);
    expect(screen.queryByRole('button', { name: 'Jump to latest' })).toBeNull();

    setScroll(log, { scrollHeight: 1000, clientHeight: 300, scrollTop: 100 });
    fireEvent.scroll(log);
    const jump = screen.getByRole('button', { name: 'Jump to latest' });

    // New text does not drag the reader down while they are reading above.
    setScroll(log, { scrollHeight: 1200, clientHeight: 300, scrollTop: 100 });
    rerender(
      <TranscriptStream {...base} segments={[segment(0, { translation: done('a') }), segment(1, { translation: done('b') })]} />,
    );
    expect(log.scrollTop).toBe(100);

    fireEvent.click(jump);
    expect(screen.queryByRole('button', { name: 'Jump to latest' })).toBeNull();
    expect(log.scrollTop).toBe(1200);
  });

  it('follows new text while the reader is at the bottom', () => {
    const { rerender } = render(<TranscriptStream {...base} segments={[segment(0, { translation: done('a') })]} />);
    const log = screen.getByRole('log');
    setScroll(log, { scrollHeight: 1000, clientHeight: 300, scrollTop: 690 }); // within 48px of the end
    fireEvent.scroll(log);
    setScroll(log, { scrollHeight: 1100, clientHeight: 300, scrollTop: 690 });
    rerender(
      <TranscriptStream {...base} segments={[segment(0, { translation: done('a') }), segment(1, { translation: done('b') })]} />,
    );
    expect(log.scrollTop).toBe(1100);
  });

  it('never covers the last line: no fixed or sticky positioning in the live styles', () => {
    for (const file of ['transcript.css', 'live.css']) {
      const css = readFileSync(resolve(__dirname, '../src/meeting/live', file), 'utf8');
      expect(css).not.toMatch(/position:\s*(fixed|sticky)/);
    }
  });

  it('uses the readable glass surface', () => {
    render(<TranscriptStream {...base} />);
    expect(document.querySelector('[data-strength="readable"]')).toBeTruthy();
  });

  it('large text option is reflected on the transcript', () => {
    render(<TranscriptStream {...base} size="large" />);
    expect(document.querySelector('[data-size="large"]')).toBeTruthy();
  });
});

/* ---------------- live screen ---------------- */

describe('Live meeting screen', () => {
  it('shows the transcript for a live meeting and a Stop button that ends the session', async () => {
    const h = harness();
    const { socket } = await goLive(h);
    act(() => socket.receive({ type: 'transcript.final', segment: segment(0, { text: 'Selam', translation: { status: 'pending', language: 'en', text: null } }) }));
    act(() =>
      socket.receive({ type: 'translation.final', segmentId: 'seg-000001', language: 'en', text: 'Hi there', translationMs: 300, pipelineMs: 1400 }),
    );
    expect(screen.getByText('Selam')).toBeTruthy();
    expect(screen.getByText('Hi there')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /End and summarize/ }));
    await waitFor(() => expect(socket.jsonSent.some((m) => m.type === 'session.end')).toBe(true));
    expect(screen.getByRole('button', { name: /Ending/ })).toBeTruthy();
  });

  it('retries a failed translation through the engine', async () => {
    const h = harness();
    const { socket } = await goLive(h);
    act(() => socket.receive({ type: 'transcript.final', segment: segment(0, { text: 'Merhaba' }) }));
    act(() =>
      socket.receive({
        type: 'translation.failed',
        segmentId: 'seg-000001',
        error: { code: 'TRANSLATION_TIMEOUT', message: 'slow', retryable: true },
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: /Retry/ }));
    expect(socket.jsonSent.some((m) => m.type === 'translation.retry' && m.segmentId === 'seg-000001')).toBe(true);
  });

  it('shows connection, speech and translation status with the last pipeline time', async () => {
    const h = harness();
    const { socket } = await goLive(h);
    act(() =>
      socket.receive({
        type: 'status',
        sessionId: 's1',
        state: 'active',
        stt: 'connected',
        translation: 'ok',
        liveNotes: 'ok',
        services: startedMessage.services,
      }),
    );
    act(() => socket.receive({ type: 'transcript.final', segment: segment(0) }));
    act(() =>
      socket.receive({ type: 'translation.final', segmentId: 'seg-000001', language: 'en', text: 'x', translationMs: 300, pipelineMs: 1400 }),
    );
    const bar = screen.getByRole('list', { name: 'Meeting status' });
    expect(within(bar).getByText('Connected')).toBeTruthy();
    expect(within(bar).getByText('Listening')).toBeTruthy();
    expect(within(bar).getByText('Ready')).toBeTruthy();
    expect(within(bar).getByText('1.4 s')).toBeTruthy();
  });

  it('mutes and unmutes the microphone', async () => {
    const h = harness();
    await goLive(h);
    const mic = screen.getByRole('button', { name: /Microphone/ });
    expect(mic.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(mic);
    expect(h.capture.setMicEnabled).toHaveBeenLastCalledWith(false);
    expect(mic.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(mic);
    expect(h.capture.setMicEnabled).toHaveBeenLastCalledWith(true);
  });

  it('offers to share the tab again when tab audio was asked for but is missing', async () => {
    const h = harness({
      captureStart: async () => ({
        active: { mic: true, tab: false },
        issues: [{ code: 'TAB_AUDIO_NOT_SHARED', message: 'no audio', retryable: true }],
      }),
    });
    await goLive(h, true);
    expect(screen.getByText('No audio from the meeting tab')).toBeTruthy();
    const share = screen.getAllByRole('button', { name: 'Share tab audio' });
    fireEvent.click(share[0]!);
    expect(h.capture.reshareTab).toHaveBeenCalledTimes(1);
  });

  it('suggests headphones when the microphone and the meeting tab are both on', async () => {
    const h = harness({ captureStart: async () => ({ active: { mic: true, tab: true }, issues: [] }) });
    await goLive(h, true);
    expect(screen.getByText('Use headphones to avoid echo.')).toBeTruthy();
    expect(screen.getByText('Tab audio on')).toBeTruthy();
  });

  it('shows a reconnecting notice and lets the reader dismiss warnings', async () => {
    const h = harness();
    const { socket } = await goLive(h);
    act(() =>
      socket.receive({ type: 'error', error: { code: 'TRANSLATION_FAILED', message: 'x', retryable: true }, fatal: false }),
    );
    expect(await screen.findByText('Some translations may be late')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Dismiss notice/ }));
    expect(screen.queryByText('Some translations may be late')).toBeNull();
  });

  it('shows live notes in a side panel, with a paused message when they are unhealthy', async () => {
    const h = harness();
    const { socket } = await goLive(h);
    act(() => socket.receive({ type: 'notes.live', sessionId: 's1', notes: liveNotes }));
    expect(screen.getByText('Toplantı devam ediyor.')).toBeTruthy();
    act(() =>
      socket.receive({
        type: 'status',
        sessionId: 's1',
        state: 'active',
        stt: 'connected',
        translation: 'ok',
        liveNotes: 'degraded',
        services: startedMessage.services,
      }),
    );
    expect(screen.getByText(/Live notes are paused for now/)).toBeTruthy();
  });

  it('the live notes panel can be hidden and the choice is remembered', async () => {
    const h = harness();
    await goLive(h);
    const toggle = screen.getByRole('button', { name: 'Live notes' });
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(toggle);
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(localStorage.getItem('p01.liveNotesPanel')).toBe('off');
  });

  it('larger text is a toggle that sticks', async () => {
    const h = harness();
    await goLive(h);
    fireEvent.click(screen.getByRole('button', { name: 'Larger text' }));
    expect(document.querySelector('[data-size="large"]')).toBeTruthy();
    expect(localStorage.getItem('minuvo.textSize')).toBe('large');
  });
});

/* ---------------- opening the route without an in-memory session ---------------- */

describe('Meeting route without a live session', () => {
  it('says the meeting is no longer live when the server still runs it', async () => {
    const h = harness();
    h.api.getSession.mockResolvedValue({
      sessionId: 's9',
      state: 'active',
      config: sessionConfig,
      startedAt: '2026-11-20T14:00:00.000Z',
      endedAt: null,
      durationMs: 0,
      segmentCount: 0,
      notes: readyInfo,
      downloads,
    });
    h.api.getNotes.mockResolvedValue({ notes: readyInfo, finalNotes: [], liveNotes: null });
    renderRoutes(h, '/app/meeting/s9');
    expect(screen.getByRole('status').textContent).toContain('Opening your meeting');
    expect(await screen.findByRole('heading', { name: 'This meeting is no longer live' })).toBeTruthy();
    expect(h.api.getSession).toHaveBeenCalledWith('s9');
    expect(screen.getByRole('link', { name: /New meeting/ }).getAttribute('href')).toBe('/app/new');
  });

  it('says the meeting was not found for an unknown id', async () => {
    const h = harness();
    h.api.getSession.mockRejectedValue(
      new ApiError({ code: 'SESSION_NOT_FOUND', message: 'nope', retryable: false }, 404),
    );
    h.api.getNotes.mockRejectedValue(
      new ApiError({ code: 'SESSION_NOT_FOUND', message: 'nope', retryable: false }, 404),
    );
    renderRoutes(h, '/app/meeting/zzz');
    expect(await screen.findByRole('heading', { name: 'Meeting not found' })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Back to home/ }).getAttribute('href')).toBe('/app');
  });

  it('shows a retry when the server cannot be reached', async () => {
    const h = harness();
    renderRoutes(h, '/app/meeting/s9'); // harness REST fails with "offline"
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Could not open the meeting');
    h.api.getSession.mockResolvedValue({
      sessionId: 's9',
      state: 'ended',
      config: sessionConfig,
      startedAt: '2026-11-20T14:00:00.000Z',
      endedAt: '2026-11-20T14:30:00.000Z',
      durationMs: 1_800_000,
      segmentCount: 3,
      notes: readyInfo,
      downloads,
    });
    h.api.getNotes.mockResolvedValue({ notes: readyInfo, finalNotes: [notes], liveNotes: null });
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    await waitFor(() => expect(h.api.getSession).toHaveBeenCalledTimes(2));
  });
});
