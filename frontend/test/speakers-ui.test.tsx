import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NotesInfo, NotesResponse, SessionInfoResponse, Speaker } from '@p01/shared';
import { ApiError } from '../src/net/api';
import { MeetingProvider, useMeetingContext } from '../src/meeting/meeting-context';
import { buildNotesMarkdown } from '../src/meeting/ended/notes-markdown';
import { NotesDocument } from '../src/meeting/ended/NotesDocument';
import { TranscriptStream } from '../src/meeting/live/TranscriptStream';
import MeetingPage from '../src/pages/MeetingPage';
import { SpeakersBar } from '../src/speakers/SpeakersBar';
import { buildSpeakerIndex } from '../src/speakers/speaker-index';
import { SpeakersContext } from '../src/speakers/speakers-context';
import type { SpeakerChangeResult } from '../src/state/use-meeting';
import type { SetupValues } from '../src/state/settings';
import { FakeWebSocket } from './fake-websocket';
import { configResponse, downloads, notes, readyInfo, segment, sessionConfig, speaker, startedMessage } from './fixtures';
import { harness, type Harness } from './meeting-harness';

const ok: SpeakerChangeResult = { ok: true, notesStale: false };
const done = (text: string) => ({ status: 'done' as const, language: 'en' as const, text });

beforeEach(() => {
  FakeWebSocket.reset();
  localStorage.clear();
});

/* ---------------- SpeakersBar ---------------- */

function Bar({
  initial = [speaker(1), speaker(2, { displayName: 'Ayşe' })],
  onRename = vi.fn(async () => ok),
  onMerge = vi.fn(async () => ok),
}: {
  initial?: Speaker[];
  onRename?: (id: string, name: string | null) => Promise<SpeakerChangeResult>;
  onMerge?: (from: string[], into: string) => Promise<SpeakerChangeResult>;
}) {
  const [list] = useState(initial);
  return <SpeakersBar speakers={buildSpeakerIndex(list)} onRename={onRename} onMerge={onMerge} />;
}

const type = (input: HTMLElement, value: string) => fireEvent.change(input, { target: { value } });
const submit = (input: HTMLElement) => fireEvent.submit(input.closest('form') as HTMLFormElement);

describe('SpeakersBar: rename', () => {
  it('lists one chip per speaker with its name', () => {
    render(<Bar />);
    const list = screen.getByRole('list', { name: 'Speakers in this meeting' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(within(list).getByText('Speaker 1')).toBeTruthy();
    expect(within(list).getByText('Ayşe')).toBeTruthy();
  });

  it('opens an inline, labelled field and saves a valid name', async () => {
    const onRename = vi.fn(async () => ok);
    render(<Bar onRename={onRename} />);
    fireEvent.click(screen.getByRole('button', { name: 'Rename Speaker 1' }));
    const input = screen.getByLabelText('Speaker name');
    expect(document.activeElement).toBe(input);
    type(input, '  Mehmet  ');
    submit(input);
    await waitFor(() => expect(onRename).toHaveBeenCalledWith('spk-1', 'Mehmet'));
    await waitFor(() => expect(screen.queryByLabelText('Speaker name')).toBeNull());
    expect(screen.getByRole('status').textContent).toBe('Renamed to Mehmet.');
  });

  it('accepts exactly 60 characters and refuses 61 with an inline message', async () => {
    const onRename = vi.fn(async () => ok);
    render(<Bar onRename={onRename} />);
    fireEvent.click(screen.getByRole('button', { name: 'Rename Speaker 1' }));
    const input = screen.getByLabelText('Speaker name');

    type(input, 'x'.repeat(61));
    submit(input);
    expect((await screen.findByRole('alert')).textContent).toBe('Use 60 characters or fewer.');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(onRename).not.toHaveBeenCalled();

    type(input, 'x'.repeat(60));
    expect(screen.queryByRole('alert')).toBeNull(); // typing clears the error
    submit(input);
    await waitFor(() => expect(onRename).toHaveBeenCalledWith('spk-1', 'x'.repeat(60)));
  });

  it('an empty name resets to the automatic name (null)', async () => {
    const onRename = vi.fn(async () => ok);
    render(<Bar onRename={onRename} />);
    fireEvent.click(screen.getByRole('button', { name: 'Rename Ayşe' }));
    const input = screen.getByLabelText('Speaker name') as HTMLInputElement;
    expect(input.value).toBe('Ayşe');
    type(input, '   ');
    submit(input);
    await waitFor(() => expect(onRename).toHaveBeenCalledWith('spk-2', null));
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Name reset to the automatic name.'));
  });

  it('does not call the server when nothing changed', async () => {
    const onRename = vi.fn(async () => ok);
    render(<Bar onRename={onRename} />);
    fireEvent.click(screen.getByRole('button', { name: 'Rename Ayşe' }));
    submit(screen.getByLabelText('Speaker name'));
    await waitFor(() => expect(screen.queryByLabelText('Speaker name')).toBeNull());
    expect(onRename).not.toHaveBeenCalled();
  });

  it('Escape cancels and hands focus back to the Rename button', async () => {
    const onRename = vi.fn(async () => ok);
    render(<Bar onRename={onRename} />);
    fireEvent.click(screen.getByRole('button', { name: 'Rename Speaker 1' }));
    const input = screen.getByLabelText('Speaker name');
    type(input, 'Zed');
    fireEvent.keyDown(input, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByLabelText('Speaker name')).toBeNull());
    expect(onRename).not.toHaveBeenCalled();
    expect(screen.getByText('Speaker 1')).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Rename Speaker 1' })));
  });

  it('shows a friendly error when the server refuses, and keeps the field open', async () => {
    const onRename = vi.fn(
      async (): Promise<SpeakerChangeResult> => ({
        ok: false,
        status: 409,
        error: { code: 'INVALID_STATE', message: 'speaker is merged', retryable: false },
      }),
    );
    render(<Bar onRename={onRename} />);
    fireEvent.click(screen.getByRole('button', { name: 'Rename Speaker 1' }));
    const input = screen.getByLabelText('Speaker name');
    type(input, 'Zed');
    submit(input);
    expect((await screen.findByRole('alert')).textContent).toBe('This speaker was already merged into another one.');
    expect(screen.getByLabelText('Speaker name')).toBeTruthy();
  });
});

describe('SpeakersBar: merge', () => {
  it('needs two speakers to offer a merge', () => {
    render(<Bar initial={[speaker(1)]} />);
    expect(screen.queryByRole('button', { name: /Merge/ })).toBeNull();
  });

  it('shows a confirmation that says it is permanent; Keep separate cancels without a request', async () => {
    const onMerge = vi.fn(async () => ok);
    render(<Bar onMerge={onMerge} />);
    fireEvent.click(screen.getByRole('button', { name: 'Merge Speaker 1 into another speaker' }));

    const dialog = await screen.findByRole('alertdialog', { name: 'Merge speakers?' });
    expect(within(dialog).getByText('This is permanent. Merged speakers cannot be split again.')).toBeTruthy();
    expect(within(dialog).getByText(/Everything Speaker 1 said will be shown as Ayşe/)).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Keep separate' }));

    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep separate' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(onMerge).not.toHaveBeenCalled();
  });

  it('Escape also cancels', async () => {
    const onMerge = vi.fn(async () => ok);
    render(<Bar onMerge={onMerge} />);
    fireEvent.click(screen.getByRole('button', { name: 'Merge Speaker 1 into another speaker' }));
    fireEvent.keyDown(await screen.findByRole('alertdialog'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(onMerge).not.toHaveBeenCalled();
  });

  it('confirming merges the chosen speaker into the chosen target', async () => {
    const onMerge = vi.fn(async () => ok);
    render(<Bar initial={[speaker(1), speaker(2, { displayName: 'Ayşe' }), speaker(3)]} onMerge={onMerge} />);
    fireEvent.click(screen.getByRole('button', { name: 'Merge Speaker 1 into another speaker' }));
    const dialog = await screen.findByRole('alertdialog');
    const select = within(dialog).getByLabelText('Merge into') as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual(['Ayşe', 'Speaker 3']);
    fireEvent.change(select, { target: { value: 'spk-3' } });
    expect(within(dialog).getByText(/shown as Speaker 3/)).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Merge permanently' }));
    await waitFor(() => expect(onMerge).toHaveBeenCalledWith(['spk-1'], 'spk-3'));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(screen.getByRole('status').textContent).toBe('Speaker 1 was merged into Speaker 3.');
  });

  it('keeps the dialog open with an error when the merge fails', async () => {
    const onMerge = vi.fn(
      async (): Promise<SpeakerChangeResult> => ({
        ok: false,
        status: 0,
        error: { code: 'CONNECTION_LOST', message: 'x', retryable: true },
      }),
    );
    render(<Bar onMerge={onMerge} />);
    fireEvent.click(screen.getByRole('button', { name: 'Merge Speaker 1 into another speaker' }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Merge permanently' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe('Could not reach the server. Try again.');
    expect(screen.getByRole('alertdialog')).toBeTruthy();
  });
});

/* ---------------- transcript labels ---------------- */

describe('TranscriptStream: speaker labels', () => {
  const props = {
    segments: [
      segment(0, { text: 'Merhaba', speakerId: 'spk-1', translation: done('Hello') }),
      segment(1, { text: 'Selam', speakerId: 'spk-2', translation: done('Hi') }),
      segment(2, { text: 'Kimse', translation: done('Nobody') }),
      segment(3, { text: 'Bilinmeyen', speakerId: 'spk-9', translation: done('Unknown') }),
    ],
    partial: null,
    draft: null,
    gaps: [],
    session: { sourceLanguage: 'tr', targetLanguage: 'en', bidirectional: true },
  } as const;

  function renderWith(list: Speaker[]) {
    const view = render(
      <SpeakersContext.Provider value={buildSpeakerIndex(list)}>
        <TranscriptStream {...props} />
      </SpeakersContext.Provider>,
    );
    return (next: Speaker[]) =>
      view.rerender(
        <SpeakersContext.Provider value={buildSpeakerIndex(next)}>
          <TranscriptStream {...props} />
        </SpeakersContext.Provider>,
      );
  }

  const labelOf = (text: string) =>
    screen.getByText(text).closest('[data-segment-id]')?.querySelector('[data-testid="speaker-label"]');

  it('labels each segment with the speaker name and colour, and nothing for unknown ids', () => {
    renderWith([speaker(1), speaker(2, { displayName: 'Ayşe' })]);
    expect(labelOf('Merhaba')?.textContent).toBe('Speaker 1');
    expect(labelOf('Merhaba')?.getAttribute('data-color')).toBe('1');
    expect(labelOf('Selam')?.textContent).toBe('Ayşe');
    expect(labelOf('Selam')?.getAttribute('data-color')).toBe('2');
    expect(labelOf('Kimse')).toBeNull(); // no speakerId
    expect(labelOf('Bilinmeyen')).toBeNull(); // id not announced (yet)
  });

  it('updates labels when the speaker list changes: rename, merge, and a late announcement', () => {
    const rerender = renderWith([speaker(1), speaker(2)]);
    rerender([speaker(1, { displayName: 'Mehmet' }), speaker(2)]);
    expect(labelOf('Merhaba')?.textContent).toBe('Mehmet');
    expect(labelOf('Selam')?.textContent).toBe('Speaker 2');

    rerender([speaker(1, { displayName: 'Mehmet' }), speaker(2, { mergedInto: 'spk-1' })]);
    expect(labelOf('Selam')?.textContent).toBe('Mehmet');
    expect(labelOf('Selam')?.getAttribute('data-color')).toBe('1');

    rerender([speaker(1), speaker(2), speaker(9)]);
    expect(labelOf('Bilinmeyen')?.textContent).toBe('Speaker 9');
  });

  it('shows the speaker of the open partial line', () => {
    render(
      <SpeakersContext.Provider value={buildSpeakerIndex([speaker(1, { displayName: 'Ayşe' })])}>
        <TranscriptStream
          {...props}
          segments={[]}
          partial={{ segmentId: 'seg-000009', revision: 1, text: 'yarım', language: 'tr', startMs: 0, speakerId: 'spk-1' }}
        />
      </SpeakersContext.Provider>,
    );
    const row = screen.getByText('yarım').closest('[data-state]');
    expect(row?.querySelector('[data-testid="speaker-label"]')?.textContent).toBe('Ayşe');
  });
});

/* ---------------- notes use current names ---------------- */

const ownedNotes = {
  ...notes,
  keyPoints: [{ text: 'Lansman takvimde', sourceSegmentIds: [], speakerIds: ['spk-1', 'spk-2'] }],
  actionItems: [
    { owner: 'Speaker 1', ownerSpeakerId: 'spk-1', task: 'Duyuruyu hazırla', due: 'cuma', sourceSegmentIds: [] },
    { owner: 'Ayşe', task: 'Odayı ayır', due: null, sourceSegmentIds: [] },
  ],
};

describe('notes show the current speaker names', () => {
  const index = buildSpeakerIndex([speaker(1, { displayName: 'Mehmet' }), speaker(2, { mergedInto: 'spk-1' })]);

  it('NotesDocument: owner and key-point speakers (full and compact), with the owner text as fallback', () => {
    const { unmount } = render(
      <SpeakersContext.Provider value={index}>
        <NotesDocument notes={ownedNotes} />
      </SpeakersContext.Provider>,
    );
    const table = screen.getByRole('table');
    expect(within(table).getByText('Mehmet')).toBeTruthy();
    expect(within(table).queryByText('Speaker 1')).toBeNull();
    expect(within(table).getByText('Ayşe')).toBeTruthy(); // no ownerSpeakerId: the text it carries
    expect(screen.getByText('Lansman takvimde').closest('li')?.textContent).toBe('Lansman takvimde Mehmet'); // merged speakers count once
    unmount();

    render(
      <SpeakersContext.Provider value={index}>
        <NotesDocument notes={ownedNotes} compact />
      </SpeakersContext.Provider>,
    );
    const owner = screen.getAllByText('Mehmet', { selector: 'bdi' }).find((el) => el.closest('li')?.textContent?.includes('Duyuruyu'));
    expect(owner).toBeTruthy();
  });

  it('without speakers it renders exactly the owner text', () => {
    render(<NotesDocument notes={ownedNotes} />);
    expect(within(screen.getByRole('table')).getByText('Speaker 1')).toBeTruthy();
  });

  it('notes Markdown uses current names for owners, key points and transcript lines', () => {
    const segments = [segment(1, { text: 'Merhaba', speakerId: 'spk-2' }), segment(2, { text: 'Kimse' })];
    const markdown = buildNotesMarkdown({ notes: ownedNotes, segments, speakers: index });
    expect(markdown).toContain('- [ ] **Mehmet**: Duyuruyu hazırla (due: cuma)');
    expect(markdown).toContain('- [ ] **Ayşe**: Odayı ayır');
    expect(markdown).toContain('- Lansman takvimde \u2014 Mehmet');
    expect(markdown).toContain('Mehmet: Merhaba');
    expect(markdown).toMatch(/\*\*00:06\*\* Kimse/);
  });

  it('notes Markdown is unchanged without speakers', () => {
    const markdown = buildNotesMarkdown({ notes: ownedNotes, segments: [] });
    expect(markdown).toContain('- [ ] **Speaker 1**: Duyuruyu hazırla (due: cuma)');
    expect(markdown).toContain('- Lansman takvimde\n');
  });
});

/* ---------------- full flows ---------------- */

const values: SetupValues = {
  sourceLanguage: 'tr',
  targetLanguage: 'en',
  bidirectional: true,
  mic: true,
  tab: false,
  notesLanguage: null,
};

function Starter() {
  const meeting = useMeetingContext();
  return (
    <button type="button" onClick={() => void meeting.start(values)}>
      Start now
    </button>
  );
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
          { path: 'new', element: <Starter /> },
          { path: 'meeting/:sessionId', element: <MeetingPage /> },
        ],
      },
    ],
    { initialEntries: [path] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

async function v3Harness(): Promise<Harness> {
  const h = harness();
  h.api.getConfig.mockResolvedValue({
    ...configResponse,
    protocolVersion: 3,
    supportedProtocolVersions: [2, 3],
  });
  return h;
}

describe('live meeting with speakers', () => {
  async function goLive(h: Harness) {
    const router = renderRoutes(h, '/app/new');
    // the setup screen only enables Start once /api/config answered
    await waitFor(() => expect(h.api.getConfig).toHaveBeenCalled());
    await act(async () => undefined);
    fireEvent.click(screen.getByRole('button', { name: 'Start now' }));
    await waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    act(() => FakeWebSocket.last.open());
    act(() => FakeWebSocket.last.receive(startedMessage));
    await waitFor(() => expect(router.state.location.pathname).toBe('/app/meeting/s1'));
    return FakeWebSocket.last;
  }

  it('speaks v3 when the server config allows it, and labels lines as speakers.update arrives', async () => {
    const h = await v3Harness();
    const socket = await goLive(h);
    expect(socket.jsonSent[0]?.protocolVersion).toBe(3);
    expect(screen.queryByRole('region', { name: 'Speakers' })).toBeNull();

    act(() => socket.receive({ type: 'speakers.update', sessionId: 's1', speakers: [speaker(1)] }));
    act(() =>
      socket.receive({
        type: 'transcript.final',
        segment: segment(0, { text: 'Merhaba herkese', speakerId: 'spk-1', translation: done('Hello everyone') }),
      }),
    );
    const row = (await screen.findByText('Merhaba herkese')).closest('[data-segment-id]') as HTMLElement;
    expect(within(row).getByTestId('speaker-label').textContent).toBe('Speaker 1');
    expect(screen.getByRole('region', { name: 'Speakers' })).toBeTruthy();

    act(() =>
      socket.receive({ type: 'speakers.update', sessionId: 's1', speakers: [speaker(1, { displayName: 'Ayşe' })] }),
    );
    await waitFor(() => expect(within(row).getByTestId('speaker-label').textContent).toBe('Ayşe'));
  });

  it('renames through the REST API and shows the name', async () => {
    const h = await v3Harness();
    const socket = await goLive(h);
    h.speakersApi.rename.mockResolvedValue({ speakers: [speaker(1, { displayName: 'Ayşe' })], notesStale: false });
    act(() => socket.receive({ type: 'speakers.update', sessionId: 's1', speakers: [speaker(1)] }));
    fireEvent.click(await screen.findByRole('button', { name: 'Rename Speaker 1' }));
    const input = screen.getByLabelText('Speaker name');
    type(input, 'Ayşe');
    submit(input);
    await waitFor(() => expect(h.speakersApi.rename).toHaveBeenCalledWith('s1', 'spk-1', 'Ayşe'));
    // While the socket is live the list comes from speakers.update, not from the REST answer.
    expect(screen.queryByRole('button', { name: 'Rename Ayşe' })).toBeNull();
    act(() =>
      socket.receive({ type: 'speakers.update', sessionId: 's1', speakers: [speaker(1, { displayName: 'Ayşe' })] }),
    );
    await waitFor(() => expect(screen.getByRole('button', { name: 'Rename Ayşe' })).toBeTruthy());
  });

  it('a late REST rename answer does not overwrite a newer speakers.update, but notesStale still counts', async () => {
    const h = await v3Harness();
    const socket = await goLive(h);
    let answer: (value: { speakers: Speaker[]; notesStale: boolean }) => void = () => undefined;
    h.speakersApi.rename.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    act(() => socket.receive({ type: 'speakers.update', sessionId: 's1', speakers: [speaker(1)] }));
    fireEvent.click(await screen.findByRole('button', { name: 'Rename Speaker 1' }));
    const input = screen.getByLabelText('Speaker name');
    type(input, 'Ayşe');
    submit(input);
    await waitFor(() => expect(h.speakersApi.rename).toHaveBeenCalled());
    // A newer list (another rename) arrives first, then the older REST answer.
    act(() =>
      socket.receive({ type: 'speakers.update', sessionId: 's1', speakers: [speaker(1, { displayName: 'Zeynep' })] }),
    );
    await act(async () => answer({ speakers: [speaker(1, { displayName: 'Ayşe' })], notesStale: true }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Rename Zeynep' })).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Rename Ayşe' })).toBeNull();
  });

  it('merges through the REST API after the permanent confirmation', async () => {
    const h = await v3Harness();
    const socket = await goLive(h);
    h.speakersApi.merge.mockResolvedValue({
      speakers: [speaker(1, { mergedInto: 'spk-2' }), speaker(2)],
      notesStale: false,
    });
    act(() => socket.receive({ type: 'speakers.update', sessionId: 's1', speakers: [speaker(1), speaker(2)] }));
    fireEvent.click(await screen.findByRole('button', { name: 'Merge Speaker 1 into another speaker' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Merge permanently' }));
    await waitFor(() => expect(h.speakersApi.merge).toHaveBeenCalledWith('s1', ['spk-1'], 'spk-2'));
    act(() =>
      socket.receive({
        type: 'speakers.update',
        sessionId: 's1',
        speakers: [speaker(1, { mergedInto: 'spk-2' }), speaker(2)],
      }),
    );
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Rename Speaker 1' })).toBeNull());
    expect(screen.getByRole('button', { name: 'Rename Speaker 2' })).toBeTruthy();
  });

  it('refreshes the list when the server says the speaker is gone', async () => {
    const h = await v3Harness();
    const socket = await goLive(h);
    h.speakersApi.rename.mockRejectedValue(new ApiError({ code: 'NOT_FOUND', message: 'gone', retryable: false }, 404));
    h.speakersApi.list.mockResolvedValue([speaker(2)]);
    act(() => socket.receive({ type: 'speakers.update', sessionId: 's1', speakers: [speaker(1), speaker(2)] }));
    fireEvent.click(await screen.findByRole('button', { name: 'Rename Speaker 1' }));
    const input = screen.getByLabelText('Speaker name');
    type(input, 'Zed');
    submit(input);
    await waitFor(() => expect(h.speakersApi.list).toHaveBeenCalledWith('s1'));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Rename Speaker 1' })).toBeNull());
  });

  it('forwards the capture levels as audio.levels about once a second on v3', async () => {
    const h = await v3Harness();
    const socket = await goLive(h);
    for (let i = 0; i < 10; i++) act(() => h.handlers().onFrame(new ArrayBuffer(3200), { mic: -30, tab: -100 }));
    const batches = socket.jsonSent.filter((m) => m.type === 'audio.levels');
    expect(batches).toHaveLength(1);
    expect(batches[0]).toMatchObject({ fromMs: 0, frameMs: 100, mic: Array(10).fill(-30), tab: Array(10).fill(-100) });
    expect(socket.binarySent).toHaveLength(10);
  });

  it('sends no audio.levels on a v2 meeting', async () => {
    const h = harness();
    const socket = await goLive(h);
    for (let i = 0; i < 25; i++) act(() => h.handlers().onFrame(new ArrayBuffer(3200), { mic: -30, tab: -100 }));
    expect(socket.jsonSent.filter((m) => m.type === 'audio.levels')).toHaveLength(0);
    expect(socket.binarySent).toHaveLength(25);
  });

  it('a v2-only server (config says so) gets protocol 2 and a meeting without speakers', async () => {
    const h = harness(); // fixtures: protocolVersion 2, no supportedProtocolVersions
    const socket = await goLive(h);
    expect(socket.jsonSent[0]?.protocolVersion).toBe(2);
    expect(screen.queryByRole('region', { name: 'Speakers' })).toBeNull();
  });

  it('falls back to v2 when the server refuses v3 despite what the config said', async () => {
    const h = await v3Harness();
    const router = renderRoutes(h, '/app/new');
    await waitFor(() => expect(h.api.getConfig).toHaveBeenCalled());
    await act(async () => undefined);
    fireEvent.click(screen.getByRole('button', { name: 'Start now' }));
    await waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    act(() => FakeWebSocket.last.open());
    act(() =>
      FakeWebSocket.last.receive({
        type: 'error',
        error: { code: 'UNSUPPORTED_PROTOCOL_VERSION', message: 'server speaks 2', retryable: false },
        fatal: true,
      }),
    );
    expect(FakeWebSocket.instances).toHaveLength(2);
    act(() => FakeWebSocket.last.open());
    expect(FakeWebSocket.last.jsonSent[0]?.protocolVersion).toBe(2);
    act(() => FakeWebSocket.last.receive(startedMessage));
    await waitFor(() => expect(router.state.location.pathname).toBe('/app/meeting/s1'));
    expect(screen.queryByText(/protocol/i)).toBeNull();
  });
});

describe('ended meeting with speakers', () => {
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

  function openEnded(info: NotesInfo = readyInfo, speakers: Speaker[] = [speaker(1), speaker(2, { displayName: 'Ayşe' })]) {
    const h = harness();
    h.api.getSession.mockResolvedValue(sessionInfo({ notes: info }));
    h.api.getNotes.mockResolvedValue({ notes: info, finalNotes: [ownedNotes], liveNotes: null } satisfies NotesResponse);
    h.speakersApi.list.mockResolvedValue(speakers);
    renderRoutes(h, '/app/meeting/s1');
    return h;
  }

  it('loads the speakers of a reopened meeting and writes owners with their current names', async () => {
    openEnded();
    const table = await screen.findByRole('table');
    expect(within(table).getByText('Speaker 1')).toBeTruthy(); // ownerSpeakerId spk-1, not renamed yet
    expect(screen.getByRole('list', { name: 'Speakers in this meeting' })).toBeTruthy();
  });

  it('asks for the speakers in parallel with the session and notes', async () => {
    const h = harness();
    h.api.getSession.mockReturnValue(new Promise(() => undefined));
    h.api.getNotes.mockReturnValue(new Promise(() => undefined));
    h.speakersApi.list.mockResolvedValue([speaker(1)]);
    renderRoutes(h, '/app/meeting/s1');
    await waitFor(() => expect(h.speakersApi.list).toHaveBeenCalledWith('s1'));
    expect(h.api.getSession).toHaveBeenCalledWith('s1');
  });

  it('never shows the speakers of the previous meeting after switching to another one', async () => {
    const h = harness();
    let finishFirst: (speakers: Speaker[]) => void = () => undefined;
    h.api.getSession.mockImplementation(async (id: string) => sessionInfo({ sessionId: id }));
    h.api.getNotes.mockResolvedValue({ notes: readyInfo, finalNotes: [ownedNotes], liveNotes: null });
    h.speakersApi.list.mockImplementation((id: string) =>
      id === 's1'
        ? new Promise<Speaker[]>((resolve) => (finishFirst = resolve))
        : Promise.resolve([speaker(1, { displayName: 'Second meeting' })]),
    );
    const router = renderRoutes(h, '/app/meeting/s1');
    await waitFor(() => expect(h.speakersApi.list).toHaveBeenCalledWith('s1'));
    await act(async () => {
      await router.navigate('/app/meeting/s2');
    });
    await screen.findByRole('button', { name: 'Rename Second meeting' });
    await act(async () => finishFirst([speaker(1, { displayName: 'First meeting' })]));
    expect(screen.queryByText('First meeting')).toBeNull();
    expect(screen.getByRole('button', { name: 'Rename Second meeting' })).toBeTruthy();
  });

  it('works without the speakers route (older server): notes still show', async () => {
    const h = harness();
    h.api.getSession.mockResolvedValue(sessionInfo());
    h.api.getNotes.mockResolvedValue({ notes: readyInfo, finalNotes: [ownedNotes], liveNotes: null });
    h.speakersApi.list.mockRejectedValue(new ApiError({ code: 'NOT_FOUND', message: 'x', retryable: false }, 404));
    renderRoutes(h, '/app/meeting/s1');
    expect(await screen.findByRole('table')).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Speakers in this meeting' })).toBeNull();
  });

  it('a rename updates the owner in the notes and shows the stale hint when the server says notesStale', async () => {
    const h = openEnded();
    h.speakersApi.rename.mockResolvedValue({
      speakers: [speaker(1, { displayName: 'Mehmet' }), speaker(2, { displayName: 'Ayşe' })],
      notesStale: true,
    });
    await screen.findByRole('table');
    await screen.findByRole('button', { name: 'Rename Speaker 1' });
    expect(screen.queryByTestId('notes-stale')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Rename Speaker 1' }));
    const input = screen.getByLabelText('Speaker name');
    type(input, 'Mehmet');
    submit(input);

    const hint = await screen.findByTestId('notes-stale');
    expect(hint.textContent).toContain('written before you changed speaker names');
    expect(within(screen.getByRole('table')).getByText('Mehmet')).toBeTruthy();

    // regenerating clears the hint
    fireEvent.click(within(hint).getByRole('button', { name: 'Regenerate with current names' }));
    await waitFor(() => expect(h.api.requestNotes).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByTestId('notes-stale')).toBeNull());
  });

  it('no hint when the server says the notes are not stale', async () => {
    const h = openEnded();
    h.speakersApi.rename.mockResolvedValue({ speakers: [speaker(1, { displayName: 'Mehmet' })], notesStale: false });
    await screen.findByRole('table');
    await screen.findByRole('button', { name: 'Rename Speaker 1' });
    fireEvent.click(screen.getByRole('button', { name: 'Rename Speaker 1' }));
    const input = screen.getByLabelText('Speaker name');
    type(input, 'Mehmet');
    submit(input);
    await waitFor(() => expect(h.speakersApi.rename).toHaveBeenCalled());
    await screen.findByRole('button', { name: 'Rename Mehmet' });
    expect(screen.queryByTestId('notes-stale')).toBeNull();
  });
});
