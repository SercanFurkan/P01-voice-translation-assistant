import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SearchHit, SessionListItem, SessionListResponse } from '@p01/shared';
import { MockAuthService } from '../src/auth/mock-auth';
import { MeetingsApiError, type MeetingsApi } from '../src/meetings/meetings-api';
import { MockMeetingsApi, type MockMeeting } from '../src/meetings/mock-meetings';
import { createAppRouter } from '../src/router';
import { memoryStorage } from './memory-storage';
import { deferred } from './fixtures';
import { fakeServices } from './meeting-harness';

function item(n: number, over: Partial<SessionListItem> = {}): MockMeeting {
  const day = String((n % 27) + 1).padStart(2, '0');
  return {
    sessionId: `s${n}`,
    title: `Meeting ${n}`,
    customTitle: false,
    state: 'ended',
    startedAt: `2026-11-${day}T10:00:00.000Z`,
    endedAt: `2026-11-${day}T10:30:00.000Z`,
    durationMs: 30 * 60_000,
    sourceLanguage: 'tr',
    targetLanguage: 'en',
    bidirectional: true,
    notesLanguages: ['tr'],
    segmentCount: 10,
    notesStatus: 'ready',
    speakerNames: [],
    ...over,
  };
}

async function renderAt(api: MeetingsApi, path = '/app/meetings') {
  const auth = new MockAuthService({ storage: memoryStorage() });
  await auth.signup({ name: 'Ana Kaya', email: 'ana@example.com', password: 'correct horse' });
  const services = fakeServices();
  services.meetings = api;
  const router = createAppRouter({ services, auth, initialEntries: [path] });
  const view = render(<RouterProvider router={router} />);
  return { router, ...view };
}

const rows = () => screen.queryAllByRole('listitem').filter((li) => li.classList.contains('meetings-row'));

/** An api whose calls are spies over a MockMeetingsApi. */
function spied(meetings: MockMeeting[]) {
  const base = new MockMeetingsApi({ meetings });
  return {
    list: vi.fn(base.list.bind(base)),
    search: vi.fn(base.search.bind(base)),
    rename: vi.fn(base.rename.bind(base)),
    remove: vi.fn(base.remove.bind(base)),
    deleteAccount: vi.fn(base.deleteAccount.bind(base)),
    exportAccount: vi.fn(base.exportAccount.bind(base)),
  } satisfies MeetingsApi;
}

const fail = (status: number, code = 'INTERNAL_ERROR', message = 'x', retryAfter?: number) =>
  new MeetingsApiError({ code: code as never, message, retryable: status >= 500 }, status, retryAfter);

describe('past meetings list', () => {
  it('shows a loading state, then title, date, duration, languages, notes status and speaker names', async () => {
    const gate = deferred<SessionListResponse>();
    const api = spied([
      item(1, { title: 'İstanbul planı', speakerNames: ['Elif Demir', 'Mark Hughes'], durationMs: 95 * 60_000, notesStatus: 'pending' }),
    ]);
    api.list.mockImplementationOnce(() => gate.promise);
    await renderAt(api);
    expect(await screen.findByRole('status', { name: 'Loading your meetings' })).toBeTruthy();
    gate.resolve({ items: [item(1, { title: 'İstanbul planı', speakerNames: ['Elif Demir', 'Mark Hughes'], durationMs: 95 * 60_000, notesStatus: 'pending' })], nextCursor: null });
    const link = await screen.findByRole('link', { name: 'İstanbul planı' });
    expect(link.getAttribute('href')).toBe('/app/meeting/s1');
    const row = rows()[0]!;
    expect(within(row).getByText('1 h 35 min')).toBeTruthy();
    expect(within(row).getByText(/Turkish/)).toBeTruthy();
    expect(within(row).getByText('Notes in progress')).toBeTruthy();
    expect(within(row).getByText('With Elif Demir, Mark Hughes')).toBeTruthy();
    expect(row.querySelector('time')?.getAttribute('datetime')).toBe('2026-11-02T10:00:00.000Z');
  });

  it('shows an untitled meeting and a live one with its state', async () => {
    const api = spied([item(1, { title: null }), item(2, { state: 'active', title: 'Standup' })]);
    await renderAt(api);
    await screen.findByText('Untitled meeting');
    expect(screen.getByText('In progress')).toBeTruthy();
  });

  it('pages with "Load more" using the server cursor and hides the button on the last page', async () => {
    const api = spied(Array.from({ length: 25 }, (_, i) => item(i + 1)));
    await renderAt(api);
    await waitFor(() => expect(rows()).toHaveLength(20));
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await waitFor(() => expect(rows()).toHaveLength(25));
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
    expect(api.list).toHaveBeenCalledTimes(2);
    expect(api.list.mock.calls[1]![0].cursor).toBe('c20');
  });

  it('a double click on "Load more" asks for the next page once', async () => {
    const api = spied(Array.from({ length: 25 }, (_, i) => item(i + 1)));
    await renderAt(api);
    await waitFor(() => expect(rows()).toHaveLength(20));
    const button = screen.getByRole('button', { name: 'Load more' });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(rows()).toHaveLength(25));
    expect(api.list).toHaveBeenCalledTimes(2);
  });

  it('keeps the rows and offers a retry when "Load more" fails', async () => {
    const api = spied(Array.from({ length: 25 }, (_, i) => item(i + 1)));
    await renderAt(api);
    await waitFor(() => expect(rows()).toHaveLength(20));
    api.list.mockRejectedValueOnce(fail(0, 'CONNECTION_LOST'));
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Could not load more meetings');
    expect(rows()).toHaveLength(20);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(rows()).toHaveLength(25));
  });

  it('filters by language and date range and sends them to the API', async () => {
    const api = spied([item(1, { sourceLanguage: 'de', targetLanguage: 'en' }), item(2)]);
    await renderAt(api);
    await waitFor(() => expect(rows()).toHaveLength(2));
    fireEvent.change(screen.getByLabelText('Language'), { target: { value: 'de' } });
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(api.list.mock.calls.at(-1)![0].language).toBe('de');
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-11-01' } });
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-11-30' } });
    await waitFor(() => expect(api.list.mock.calls.at(-1)![0]).toMatchObject({ language: 'de', from: new Date(2026, 10, 1).toISOString(), to: new Date(2026, 10, 31).toISOString() }));
  });

  it('reads the filters from the URL and clears them', async () => {
    const api = spied([item(1), item(2, { sourceLanguage: 'de', targetLanguage: 'fr' })]);
    await renderAt(api, '/app/meetings?language=de&from=2026-11-01');
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(api.list.mock.calls[0]![0]).toMatchObject({ language: 'de', from: new Date(2026, 10, 1).toISOString() });
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => expect(rows()).toHaveLength(2));
  });

  it('does not ask the server when the start date is after the end date', async () => {
    const api = spied([item(1)]);
    await renderAt(api);
    await waitFor(() => expect(rows()).toHaveLength(1));
    const calls = api.list.mock.calls.length;
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-11-20' } });
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-11-10' } });
    expect((await screen.findByRole('alert')).textContent).toContain('before the end date');
    expect(api.list.mock.calls.length).toBe(calls + 1); // only the "from" change reached the server
  });

  it('shows an empty state with a way to start a meeting', async () => {
    await renderAt(spied([]));
    expect(await screen.findByText('No meetings yet')).toBeTruthy();
    expect(screen.getAllByRole('link', { name: 'New meeting' }).length).toBeGreaterThan(0);
  });

  it('shows a filtered empty state with a clear button', async () => {
    await renderAt(spied([item(1)]), '/app/meetings?language=fr');
    expect(await screen.findByText('No meetings match these filters')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Clear filters' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    await screen.findByRole('link', { name: 'Meeting 1' });
  });

  it('shows an error with a retry that reloads', async () => {
    const api = spied([item(1)]);
    api.list.mockRejectedValueOnce(fail(0, 'CONNECTION_LOST'));
    await renderAt(api);
    expect((await screen.findByRole('alert')).textContent).toContain('Could not load your meetings');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByRole('link', { name: 'Meeting 1' });
  });

  it('explains when the server has no database (503)', async () => {
    const api = spied([]);
    api.list.mockRejectedValueOnce(fail(503, 'INTERNAL_ERROR', 'Past meetings need STORAGE_BACKEND=db.'));
    await renderAt(api);
    expect(await screen.findByText('Past meetings are not available here')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });
});

describe('search', () => {
  const hit = (over: Partial<SearchHit> = {}): SearchHit => ({
    sessionId: 's1',
    sessionTitle: 'İstanbul planı',
    sessionStartedAt: '2026-11-03T10:00:00.000Z',
    kind: 'segment',
    segmentId: 'seg-000004',
    startMs: 95_000,
    language: 'tr',
    notesField: null,
    snippet: 'İstanbul ofisinin açılışı',
    highlights: [[0, 8]],
    ...over,
  });

  function searchApi(items: SearchHit[], nextCursor: string | null = null) {
    const api = spied([item(1)]);
    api.search.mockResolvedValue({ items, nextCursor });
    return api;
  }

  async function submit(query: string) {
    fireEvent.change(screen.getByLabelText('Search your meetings'), { target: { value: query } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  }

  it('shows hits with a highlighted snippet, the timestamp and a link that opens the segment', async () => {
    const api = searchApi([hit()]);
    await renderAt(api);
    await screen.findByRole('link', { name: 'Meeting 1' });
    await submit('istanbul');
    const link = await screen.findByRole('link', { name: /İstanbul planı/ });
    expect(link.getAttribute('href')).toBe('/app/meeting/s1?segment=seg-000004&t=95000');
    expect(link.textContent).toContain('at 01:35');
    expect(link.textContent).toContain('Spoken');
    expect(Array.from(link.querySelectorAll('mark')).map((m) => m.textContent)).toEqual(['İstanbul']);
    expect(api.search.mock.calls[0]![0]).toMatchObject({ q: 'istanbul' });
    expect(screen.getByRole('status', { name: '' }).textContent).toBe('1 result');
  });

  it('puts the marks on the right characters for Turkish dotted and dotless I', async () => {
    // Folding "İstanbul" with toLocaleLowerCase('tr') or toLowerCase() changes the length; the ranges
    // come from the server for the ORIGINAL text, so the client must slice the original text.
    const api = searchApi([
      hit({ snippet: 'Bugün İstanbul ve ISPARTA ve ısıtma, istanbul', highlights: [[6, 14], [18, 25], [29, 35], [37, 45]] }),
    ]);
    await renderAt(api);
    await screen.findByRole('link', { name: 'Meeting 1' });
    await submit('is');
    const link = await screen.findByRole('link', { name: /İstanbul planı/ });
    expect(Array.from(link.querySelectorAll('mark')).map((m) => m.textContent)).toEqual(['İstanbul', 'ISPARTA', 'ısıtma', 'istanbul']);
    expect(link.querySelector('q')?.textContent).toBe('Bugün İstanbul ve ISPARTA ve ısıtma, istanbul');
  });

  it('works end to end with the demo API: "istanbul" marks İstanbul, ISTANBUL and istanbul', async () => {
    const api = new MockMeetingsApi();
    await renderAt(api);
    await screen.findByRole('link', { name: 'İstanbul ofisi açılış planı' });
    await submit('istanbul');
    await waitFor(() => expect(document.querySelectorAll('.meetings-hit mark').length).toBeGreaterThanOrEqual(4));
    const marked = Array.from(document.querySelectorAll('.meetings-hit mark')).map((m) => m.textContent);
    expect(marked).toEqual(expect.arrayContaining(['İstanbul', 'istanbul', 'ISTANBUL']));
  });

  it('renders markup in a snippet as text, never as HTML', async () => {
    const api = searchApi([hit({ snippet: '<img src=x onerror=alert(1)> İstanbul', highlights: [[27, 35]] })]);
    await renderAt(api);
    await screen.findByRole('link', { name: 'Meeting 1' });
    await submit('xx');
    await screen.findByRole('link', { name: /İstanbul planı/ });
    expect(document.querySelector('.meetings-hit img')).toBeNull();
    expect(document.querySelector('.meetings-hit q')?.textContent).toContain('<img src=x onerror=alert(1)>');
  });

  it('links a title or notes hit without a segment to the meeting itself', async () => {
    const api = searchApi([hit({ kind: 'title', segmentId: null, startMs: null, language: null, snippet: 'İstanbul planı', highlights: [[0, 8]] })]);
    await renderAt(api);
    await screen.findByRole('link', { name: 'Meeting 1' });
    await submit('istanbul');
    const link = await screen.findByRole('link', { name: /İstanbul planı/ });
    expect(link.getAttribute('href')).toBe('/app/meeting/s1');
  });

  it('shows a no-hit state without hiding the search box', async () => {
    const api = searchApi([]);
    await renderAt(api);
    await screen.findByRole('link', { name: 'Meeting 1' });
    await submit('zzzz');
    expect(await screen.findByText('Nothing found')).toBeTruthy();
    expect(screen.getByLabelText('Search your meetings')).toBeTruthy();
  });

  it('pages search results and clears the search back to the list', async () => {
    const api = searchApi([hit()], 'next');
    await renderAt(api);
    await screen.findByRole('link', { name: 'Meeting 1' });
    await submit('istanbul');
    await screen.findByRole('link', { name: /İstanbul planı/ });
    expect(screen.getByRole('status', { name: '' }).textContent).toBe('1+ results');
    api.search.mockResolvedValueOnce({ items: [hit({ segmentId: 'seg-000011', startMs: 412_000 })], nextCursor: null });
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await waitFor(() => expect(screen.getAllByRole('link', { name: /İstanbul planı/ })).toHaveLength(2));
    expect(api.search.mock.calls[1]![0]).toMatchObject({ q: 'istanbul', cursor: 'next' });
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    await screen.findByRole('link', { name: 'Meeting 1' });
  });

  it('shows a search error with a retry', async () => {
    const api = searchApi([]);
    api.search.mockRejectedValueOnce(fail(0, 'CONNECTION_LOST')).mockResolvedValue({ items: [hit()], nextCursor: null });
    await renderAt(api);
    await screen.findByRole('link', { name: 'Meeting 1' });
    await submit('istanbul');
    expect((await screen.findByRole('alert')).textContent).toContain('The search did not work');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByRole('link', { name: /İstanbul planı/ });
  });

  it('rejects a query over 200 characters before asking the server', async () => {
    const api = searchApi([]);
    await renderAt(api);
    await screen.findByRole('link', { name: 'Meeting 1' });
    await submit('a'.repeat(201));
    expect((await screen.findByRole('alert')).textContent).toContain('200 characters or fewer');
    expect(api.search).not.toHaveBeenCalled();
  });

  it('never logs the query or the transcript text', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
    const api = searchApi([hit({ snippet: 'gizli cümle burada', highlights: [[0, 5]] })]);
    api.search.mockResolvedValueOnce({ items: [hit({ snippet: 'gizli cümle burada', highlights: [[0, 5]] })], nextCursor: null });
    await renderAt(api);
    await screen.findByRole('link', { name: 'Meeting 1' });
    await submit('gizli-sorgu');
    await screen.findByText('gizli');
    api.search.mockRejectedValueOnce(fail(0, 'CONNECTION_LOST'));
    await submit('baska-sorgu');
    await screen.findByText('The search did not work');
    const logged = spies.flatMap((s) => s.mock.calls).flat().map((a) => String(a)).join('\n');
    expect(logged).not.toContain('gizli');
    expect(logged).not.toContain('sorgu');
    spies.forEach((s) => s.mockRestore());
  });
});

describe('rename', () => {
  async function open() {
    const api = spied([item(1, { title: 'Old title', customTitle: true })]);
    await renderAt(api);
    await screen.findByRole('link', { name: 'Old title' });
    fireEvent.click(screen.getByRole('button', { name: 'Rename Old title' }));
    return { api, input: screen.getByLabelText('Meeting title') as HTMLInputElement };
  }
  const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save' }));

  it('saves a trimmed, whitespace-collapsed title and shows it', async () => {
    const { api, input } = await open();
    expect(input.value).toBe('Old title');
    fireEvent.change(input, { target: { value: '  Yeni   toplantı  adı ' } });
    save();
    await screen.findByRole('link', { name: 'Yeni toplantı adı' });
    expect(api.rename).toHaveBeenCalledWith('s1', 'Yeni toplantı adı');
    expect(screen.queryByLabelText('Meeting title')).toBeNull();
  });

  it('rejects an empty title without asking the server', async () => {
    const { api, input } = await open();
    fireEvent.change(input, { target: { value: '   ' } });
    save();
    expect((await screen.findByRole('alert')).textContent).toContain('Enter a title');
    expect(api.rename).not.toHaveBeenCalled();
    expect(input.getAttribute('aria-invalid')).toBe('true');
  });

  it('accepts exactly 120 code points (emoji count once) and rejects 121', async () => {
    const { api, input } = await open();
    fireEvent.change(input, { target: { value: '😀'.repeat(121) } });
    save();
    expect((await screen.findByRole('alert')).textContent).toContain('120 characters or fewer');
    expect(api.rename).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '😀'.repeat(120) } });
    save();
    await waitFor(() => expect(api.rename).toHaveBeenCalledWith('s1', '😀'.repeat(120)));
  });

  it('rejects control characters and bidi controls', async () => {
    const { api, input } = await open();
    for (const bad of ['a\u0007b', 'a‮b', 'a​b']) {
      fireEvent.change(input, { target: { value: bad } });
      save();
      expect((await screen.findByRole('alert')).textContent).toContain('not allowed');
    }
    expect(api.rename).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: 'می‌خواهم' } }); // ZWNJ is allowed
    save();
    await waitFor(() => expect(api.rename).toHaveBeenCalledTimes(1));
  });

  it('shows the server error and keeps the field open', async () => {
    const { api, input } = await open();
    api.rename.mockRejectedValueOnce(fail(500));
    fireEvent.change(input, { target: { value: 'New' } });
    save();
    expect((await screen.findByRole('alert')).textContent).toContain('could not be saved');
    expect(screen.getByLabelText('Meeting title')).toBeTruthy();
  });

  it('maps a server 400 to the not-allowed-characters message', async () => {
    const { api, input } = await open();
    api.rename.mockRejectedValueOnce(fail(400, 'INVALID_MESSAGE'));
    fireEvent.change(input, { target: { value: 'New' } });
    save();
    expect((await screen.findByRole('alert')).textContent).toContain('not allowed');
  });

  it('clears the user title with null and cancels with Escape', async () => {
    const { api } = await open();
    fireEvent.click(screen.getByRole('button', { name: 'Use the automatic title' }));
    await waitFor(() => expect(api.rename).toHaveBeenCalledWith('s1', null));
    await screen.findByText('Untitled meeting');
    fireEvent.click(screen.getByRole('button', { name: 'Rename Untitled meeting' }));
    fireEvent.keyDown(screen.getByLabelText('Meeting title'), { key: 'Escape' });
    expect(screen.queryByLabelText('Meeting title')).toBeNull();
    expect(api.rename).toHaveBeenCalledTimes(1);
  });
});

describe('delete', () => {
  async function open(over: Partial<SessionListItem> = {}) {
    const api = spied([item(1, { title: 'Budget review', ...over }), item(2)]);
    await renderAt(api);
    await screen.findByRole('link', { name: 'Budget review' });
    fireEvent.click(screen.getByRole('button', { name: 'Delete Budget review' }));
    return api;
  }

  it('asks for confirmation naming the meeting, and Keep it closes without deleting', async () => {
    const api = await open();
    const dialog = screen.getByRole('alertdialog');
    expect(dialog.textContent).toContain('"Budget review"');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep it' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(api.remove).not.toHaveBeenCalled();
    expect(rows()).toHaveLength(2);
  });

  it('deletes after confirmation and removes the row', async () => {
    const api = await open();
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete meeting' }));
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(api.remove).toHaveBeenCalledWith('s1');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByText('Meeting deleted.')).toBeTruthy();
  });

  it('shows the reason for a live meeting (409) and keeps the meeting', async () => {
    const api = await open({ state: 'active' });
    api.remove.mockRejectedValueOnce(fail(409, 'INVALID_STATE', 'End the meeting before deleting it.'));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete meeting' }));
    expect((await screen.findByRole('alert')).textContent).toBe('End the meeting before deleting it.');
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    expect(rows()).toHaveLength(2);
  });

  it('shows an error for other failures and lets the user retry', async () => {
    const api = await open();
    api.remove.mockRejectedValueOnce(fail(500));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete meeting' }));
    expect((await screen.findByRole('alert')).textContent).toContain('could not be deleted');
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete meeting' }));
    await waitFor(() => expect(rows()).toHaveLength(1));
  });

  it('treats a 404 as already deleted', async () => {
    const api = await open();
    api.remove.mockRejectedValueOnce(fail(404, 'NOT_FOUND'));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete meeting' }));
    await waitFor(() => expect(rows()).toHaveLength(1));
  });
});

afterEach(() => vi.restoreAllMocks());
beforeEach(() => {
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
});
