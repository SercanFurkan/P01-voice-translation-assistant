import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NotesInfo, NotesResponse, SessionInfoResponse } from '@p01/shared';
import { MeetingProvider } from '../src/meeting/meeting-context';
import MeetingPage from '../src/pages/MeetingPage';
import SetupPage from '../src/pages/SetupPage';
import { FakeWebSocket } from './fake-websocket';
import {
  bothInfo,
  downloads,
  liveNotes,
  notes,
  notesEn,
  pendingInfo,
  readyInfo,
  segment,
  speaker,
  sessionConfig,
  startedMessage,
} from './fixtures';
import { harness, type Harness } from './meeting-harness';

const sessionInfo = (over: Partial<SessionInfoResponse> = {}): SessionInfoResponse => ({
  sessionId: 's1',
  state: 'ended',
  config: sessionConfig,
  startedAt: '2026-11-20T14:00:00.000Z',
  endedAt: '2026-11-20T14:30:00.000Z',
  durationMs: 1_800_000,
  segmentCount: 12,
  notes: readyInfo,
  downloads,
  ...over,
});

function openEnded(
  info: NotesInfo,
  finalNotes: NotesResponse['finalNotes'],
  extra: { live?: NotesResponse['liveNotes']; session?: Partial<SessionInfoResponse> } = {},
) {
  const h = harness();
  h.api.getSession.mockResolvedValue(sessionInfo({ notes: info, ...extra.session }));
  h.api.getNotes.mockResolvedValue({ notes: info, finalNotes, liveNotes: extra.live ?? null });
  return { h, router: renderRoutes(h, '/app/meeting/s1') };
}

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
          { index: true, element: <p>home</p> },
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
});

describe('Ended view: notes', () => {
  it('shows summary, highlights, decisions, action items and open questions for ready notes', async () => {
    openEnded(readyInfo, [notes]);
    expect(await screen.findByRole('heading', { level: 1, name: 'Meeting finished' })).toBeTruthy();
    expect(await screen.findByText('Lansman planı')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Summary' })).toBeTruthy();
    expect(screen.getByText('Ekip lansman tarihi üzerinde anlaştı.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Highlights' })).toBeTruthy();
    expect(screen.getByText('Lansman takvimde')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Decisions' })).toBeTruthy();
    expect(screen.getByText('Lansman 1 Aralık')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Open questions' })).toBeTruthy();
    expect(screen.getByText('Kurumsal paket fiyatı ne olacak?')).toBeTruthy();

    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('columnheader').map((c) => c.textContent)).toEqual(['Who', 'What', 'When']);
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText('Ayşe')).toBeTruthy();
    expect(within(rows[0]!).getByText('Duyuruyu hazırla')).toBeTruthy();
    expect(within(rows[0]!).getByText('önümüzdeki cuma')).toBeTruthy();
  });

  it('shows a missing owner as Unassigned and a missing date as No date', async () => {
    openEnded(readyInfo, [notes]);
    const row = (await screen.findByText('Toplantı odasını ayır')).closest('tr')!;
    expect(within(row).getByText('Unassigned')).toBeTruthy();
    expect(within(row).getByText('No date')).toBeTruthy();
  });

  it('shows the meeting facts: duration and number of segments', async () => {
    openEnded(readyInfo, [notes]);
    await screen.findByText('Lansman planı');
    expect(screen.getByText('30:00')).toBeTruthy();
    expect(screen.getByText('12 segments')).toBeTruthy();
  });

  it('pending notes show a skeleton with "Writing your notes"', async () => {
    openEnded(pendingInfo, []);
    expect(await screen.findByText('Writing your notes...')).toBeTruthy();
    expect(document.querySelector('[data-skeleton]')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Meeting notes' }).getAttribute('aria-busy')).toBe('true');
  });

  it('pending notes show the live draft while waiting', async () => {
    openEnded(pendingInfo, [], { live: liveNotes });
    expect(await screen.findByText('Draft notes')).toBeTruthy();
    expect(screen.getByText('Toplantı devam ediyor.')).toBeTruthy();
  });

  it('failed notes explain what happened and retry through regenerateNotes()', async () => {
    const failed: NotesInfo = {
      variants: [
        {
          language: 'tr',
          origin: 'generated',
          status: 'failed',
          error: { code: 'NOTES_TIMEOUT', message: 'slow', retryable: true },
        },
      ],
    };
    const { h } = openEnded(failed, []);
    h.api.requestNotes.mockImplementation(async () => {
      // The server accepted the request: from now on REST reports the notes as pending.
      h.api.getNotes.mockResolvedValue({ notes: pendingInfo, finalNotes: [], liveNotes: null });
      return { notes: pendingInfo };
    });
    expect(await screen.findByText('The notes took too long')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Write the notes again' }));
    await waitFor(() => expect(h.api.requestNotes).toHaveBeenCalledWith('s1'));
    // Back to the pending skeleton while the server works.
    expect(await screen.findByText('Writing your notes...')).toBeTruthy();
  });

  it('an empty meeting says there is nothing to write notes about, without a retry', async () => {
    const failed: NotesInfo = {
      variants: [
        {
          language: 'tr',
          origin: 'generated',
          status: 'failed',
          error: { code: 'TRANSCRIPT_EMPTY', message: 'empty', retryable: false },
        },
      ],
    };
    openEnded(failed, []);
    expect(await screen.findByText('Nothing to write notes about')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Write the notes again' })).toBeNull();
  });
});

describe('Ended view: notes language switch', () => {
  it('requests a variant that is not ready yet', async () => {
    const { h } = openEnded(readyInfo, [notes]);
    const group = await screen.findByRole('radiogroup', { name: 'Notes language' });
    expect((within(group).getByRole('radio', { name: 'Turkish' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(within(group).getByRole('radio', { name: 'English' }));
    await waitFor(() => expect(h.api.requestNotesLanguage).toHaveBeenCalledWith('s1', 'en'));
    expect(h.api.requestNotesLanguage).toHaveBeenCalledTimes(1);
  });

  it('switches between ready variants without asking the server again', async () => {
    const { h } = openEnded(bothInfo, [notes, notesEn]);
    const group = await screen.findByRole('radiogroup', { name: 'Notes language' });
    expect(screen.getByText('Lansman planı')).toBeTruthy();
    fireEvent.click(within(group).getByRole('radio', { name: 'English' }));
    expect(await screen.findByText('Launch planning')).toBeTruthy();
    expect(screen.queryByText('Lansman planı')).toBeNull();
    expect(h.api.requestNotesLanguage).not.toHaveBeenCalled();
  });

  it('shows both languages side by side', async () => {
    openEnded(bothInfo, [notes, notesEn]);
    const group = await screen.findByRole('radiogroup', { name: 'Notes language' });
    fireEvent.click(within(group).getByRole('radio', { name: 'Both languages' }));
    expect(await screen.findByText('Lansman planı')).toBeTruthy();
    expect(screen.getByText('Launch planning')).toBeTruthy();
  });

  it('a failed variant offers Try again that re-requests that language', async () => {
    const info: NotesInfo = {
      variants: [
        { language: 'tr', origin: 'generated', status: 'ready', error: null },
        {
          language: 'en',
          origin: 'translated',
          status: 'failed',
          error: { code: 'NOTES_TRANSLATION_FAILED', message: 'x', retryable: true },
        },
      ],
    };
    const { h } = openEnded(info, [notes]);
    const group = await screen.findByRole('radiogroup', { name: 'Notes language' });
    fireEvent.click(within(group).getByRole('radio', { name: 'English' }));
    expect(await screen.findByText('Could not write the English notes')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(h.api.requestNotesLanguage).toHaveBeenCalledWith('s1', 'en'));
  });
});

describe('Ended view: keywords', () => {
  it('shows keywords as chips under the summary, and nothing when absent', async () => {
    openEnded(readyInfo, [{ ...notes, keywords: ['lansman', 'bütçe'] }]);
    await screen.findByText('Lansman planı');
    const chips = within(screen.getByRole('list', { name: 'Keywords' })).getAllByRole('listitem');
    expect(chips.map((c) => c.textContent)).toEqual(['lansman', 'bütçe']);
  });

  it('omits the keywords block when there are none', async () => {
    openEnded(readyInfo, [{ ...notes, keywords: [] }]);
    await screen.findByText('Lansman planı');
    expect(screen.queryByRole('list', { name: 'Keywords' })).toBeNull();
  });
});

describe('Ended view: PDF download', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('Download PDF opens the print view and calls window.print once; it unmounts after printing', async () => {
    const print = vi.fn();
    vi.stubGlobal('print', print);
    openEnded(readyInfo, [notes]);
    await screen.findByText('Lansman planı');
    expect(screen.queryByLabelText('Printable meeting notes')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Download PDF' }));
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    const sheet = screen.getByLabelText('Printable meeting notes');
    expect(within(sheet).getByRole('heading', { level: 1, name: 'Lansman planı' })).toBeTruthy();
    expect(within(sheet).getByText('Ayşe')).toBeTruthy();
    act(() => {
      window.dispatchEvent(new Event('afterprint'));
    });
    expect(screen.queryByLabelText('Printable meeting notes')).toBeNull();
  });

  it('is offered next to the other downloads, also while the notes are still being written', async () => {
    openEnded(pendingInfo, []);
    await screen.findByText('Writing your notes...');
    expect(screen.getByRole('button', { name: 'Download PDF' })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Transcript \(\.md\)/ })).toBeTruthy();
  });
});

describe('Ended view: Notion and NotebookLM', () => {
  afterEach(() => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
  });

  it('copies the shown notes for Notion and offers NotebookLM next to the other downloads', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    openEnded(readyInfo, [notes]);
    await screen.findByText('Lansman planı');
    expect(screen.getByRole('button', { name: 'Add to NotebookLM' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Copy for Notion' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0]![0]).toContain('# Lansman planı');
    expect(await screen.findByText(/Paste it into a Notion page/)).toBeTruthy();
  });
});

describe('Ended view: downloads', () => {
  it('uses the download URLs from the session', async () => {
    openEnded(readyInfo, [notes]);
    await screen.findByText('Lansman planı');
    expect(screen.getByRole('link', { name: /Transcript \(\.md\)/ }).getAttribute('href')).toBe(downloads.markdown);
    expect(screen.getByRole('link', { name: /Transcript \(\.txt\)/ }).getAttribute('href')).toBe(downloads.text);
    expect(screen.getByRole('link', { name: /Notes \(\.md\)/ }).getAttribute('href')).toBe(
      `${downloads.notes}&lang=tr`,
    );
  });

  it('the notes link follows the language view, and "both" downloads every ready language', async () => {
    openEnded(bothInfo, [notes, notesEn]);
    const group = await screen.findByRole('radiogroup', { name: 'Notes language' });
    fireEvent.click(within(group).getByRole('radio', { name: 'English' }));
    expect(screen.getByRole('link', { name: /Notes \(\.md\)/ }).getAttribute('href')).toBe(`${downloads.notes}&lang=en`);
    fireEvent.click(within(group).getByRole('radio', { name: 'Both languages' }));
    expect(screen.getByRole('link', { name: /Notes \(\.md\)/ }).getAttribute('href')).toBe(downloads.notes);
  });

  it('transcript downloads stay available while the notes are still being written', async () => {
    openEnded(pendingInfo, []);
    await screen.findByText('Writing your notes...');
    expect(screen.getByRole('link', { name: /Transcript \(\.md\)/ })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Notes \(\.md\)/ })).toBeNull();
  });
});

describe('Ended view after a live meeting', () => {
  async function endLive() {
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
    act(() =>
      socket.receive({
        type: 'transcript.final',
        segment: segment(0, {
          text: 'Selam',
          translation: { status: 'done', language: 'en', text: 'Hi there' },
        }),
      }),
    );
    return { h, router, socket };
  }

  it('moves from the live screen to the notes when the session ends, with the transcript to read', async () => {
    const { socket } = await endLive();
    act(() =>
      socket.receive({
        type: 'session.ended',
        sessionId: 's1',
        endedAt: '2026-11-20T14:30:00.000Z',
        durationMs: 65_000,
        segmentCount: 1,
        reason: 'user',
        downloads,
        notes: pendingInfo,
      }),
    );
    expect(await screen.findByRole('heading', { level: 1, name: 'Meeting finished' })).toBeTruthy();
    expect(screen.getByText('Writing your notes...')).toBeTruthy();
    expect(screen.getByText('1 segment')).toBeTruthy();
    const details = screen.getByText('Meeting transcript').closest('details')!;
    expect(within(details).getByText('Selam')).toBeTruthy();

    act(() => socket.receive({ type: 'notes.ready', sessionId: 's1', notes }));
    act(() => socket.receive({ type: 'notes.status', sessionId: 's1', notes: readyInfo }));
    expect(await screen.findByText('Lansman planı')).toBeTruthy();
  });

  it('shows the speaker pass while it runs, then the normal notes status, and takes re-sent speakers', async () => {
    const { socket } = await endLive();
    const ended = {
      type: 'session.ended' as const,
      sessionId: 's1',
      endedAt: '2026-11-20T14:30:00.000Z',
      durationMs: 65_000,
      segmentCount: 1,
      reason: 'user' as const,
      downloads,
    };
    act(() => socket.receive({ ...ended, notes: { ...pendingInfo, speakerPass: 'running' } }));
    expect(await screen.findByText('Correcting speakers...')).toBeTruthy();
    expect(screen.queryByText('Writing your notes...')).toBeNull();

    // The pass re-sends a sentence with its corrected speaker: the same row is replaced.
    act(() => socket.receive({ type: 'speakers.update', sessionId: 's1', speakers: [speaker(1, { displayName: 'Rita' }), speaker(2, { displayName: 'Jason' })] } as never));
    act(() => socket.receive({ type: 'transcript.final', segment: segment(0, { text: 'Selam', speakerId: 'spk-2' }) }));
    const details = screen.getByText('Meeting transcript').closest('details')!;
    expect(within(details).getAllByText('Selam')).toHaveLength(1);
    expect(within(details).getByText('Jason')).toBeTruthy();

    act(() => socket.receive({ type: 'notes.status', sessionId: 's1', notes: pendingInfo }));
    expect(screen.queryByText('Correcting speakers...')).toBeNull();
    expect(screen.getByText('Writing your notes...')).toBeTruthy();
  });

  it('an interrupted meeting says so and keeps the new-meeting way out', async () => {
    const { socket } = await endLive();
    act(() =>
      socket.receive({
        type: 'session.ended',
        sessionId: 's1',
        endedAt: '2026-11-20T14:30:00.000Z',
        durationMs: 65_000,
        segmentCount: 1,
        reason: 'resume_timeout',
        downloads,
        notes: pendingInfo,
      }),
    );
    expect(await screen.findByText(/ended automatically because the connection was down/)).toBeTruthy();
  });

  it('"New meeting" goes to the setup screen', async () => {
    const { router, socket } = await endLive();
    act(() =>
      socket.receive({
        type: 'session.ended',
        sessionId: 's1',
        endedAt: '2026-11-20T14:30:00.000Z',
        durationMs: 65_000,
        segmentCount: 1,
        reason: 'user',
        downloads,
        notes: readyInfo,
      }),
    );
    fireEvent.click(await screen.findByRole('link', { name: /New meeting/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/app/new'));
    expect(await screen.findByRole('heading', { name: 'Start a meeting' })).toBeTruthy();
  });
});
