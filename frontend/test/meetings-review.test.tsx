import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionListItem, SessionListResponse } from '@p01/shared';
import { MockAuthService } from '../src/auth/mock-auth';
import { isSearchable, isValidDay, localDayStartIso } from '../src/meetings/format';
import { MeetingsApiError, type MeetingsApi } from '../src/meetings/meetings-api';
import { MockMeetingsApi, type MockMeeting } from '../src/meetings/mock-meetings';
import { usePaged } from '../src/meetings/use-paged';
import { createAppRouter } from '../src/router';
import { deferred } from './fixtures';
import { fakeServices } from './meeting-harness';
import { memoryStorage } from './memory-storage';

function item(n: number, over: Partial<SessionListItem> = {}): MockMeeting {
  return {
    sessionId: `s${n}`, title: `Meeting ${n}`, customTitle: false, state: 'ended',
    startedAt: '2026-11-10T10:00:00.000Z', endedAt: '2026-11-10T10:30:00.000Z', durationMs: 1_800_000,
    sourceLanguage: 'tr', targetLanguage: 'en', bidirectional: true, notesLanguages: ['tr'], segmentCount: 5,
    notesStatus: 'ready', speakerNames: [], ...over,
  };
}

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

async function renderAt(api: MeetingsApi, path = '/app/meetings') {
  const auth = new MockAuthService({ storage: memoryStorage() });
  await auth.signup({ name: 'Ana Kaya', email: 'ana@example.com', password: 'correct horse' });
  const services = fakeServices();
  services.meetings = api;
  const router = createAppRouter({ services, auth, initialEntries: [path] });
  render(<RouterProvider router={router} />);
  return { router };
}

beforeEach(() => {
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
});
afterEach(() => vi.restoreAllMocks());

const submit = (q: string) => {
  fireEvent.change(screen.getByLabelText('Search your meetings'), { target: { value: q } });
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
};
const fail = (status: number) => new MeetingsApiError({ code: 'INVALID_MESSAGE', message: 'x', retryable: false }, status);

describe('date filters use the local day', () => {
  const zone = process.env.TZ;
  afterEach(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });

  it('cuts at local midnight (Istanbul, UTC+3), the end day is exclusive of the next day', () => {
    process.env.TZ = 'Europe/Istanbul';
    // 01:30 local on 5 Jan is 22:30Z on 4 Jan: it must fall inside "from 5 Jan".
    expect(localDayStartIso('2026-01-05')).toBe('2026-01-04T21:00:00.000Z');
    expect(Date.parse('2026-01-04T22:30:00.000Z')).toBeGreaterThanOrEqual(Date.parse(localDayStartIso('2026-01-05')));
    expect(localDayStartIso('2026-01-05', 1)).toBe('2026-01-05T21:00:00.000Z');
    expect(localDayStartIso('2026-12-31', 1)).toBe('2026-12-31T21:00:00.000Z');
  });

  it('the list shows that meeting when the filter is that day, and the page sends the local boundaries', async () => {
    process.env.TZ = 'Europe/Istanbul';
    const api = spied([item(1, { startedAt: '2026-01-04T22:30:00.000Z' }), item(2, { startedAt: '2026-01-04T20:30:00.000Z' })]);
    await renderAt(api, '/app/meetings?from=2026-01-05&to=2026-01-05');
    await screen.findByRole('link', { name: 'Meeting 1' });
    expect(screen.queryByRole('link', { name: 'Meeting 2' })).toBeNull();
    expect(api.list.mock.calls[0]![0]).toMatchObject({ from: '2026-01-04T21:00:00.000Z', to: '2026-01-05T21:00:00.000Z' });
  });

  it('accepts only real calendar days with a year of 1000 or later', () => {
    expect(isValidDay('2026-02-28')).toBe(true);
    expect(isValidDay('2026-02-30')).toBe(false);
    expect(isValidDay('0999-01-01')).toBe(false);
    expect(isValidDay('1000-06-01')).toBe(false);
    expect(isValidDay('1001-01-01')).toBe(true);
    expect(isValidDay('9998-12-31')).toBe(true);
    expect(isValidDay('9999-01-01')).toBe(false);
    expect(isValidDay('2026-13-01')).toBe(false);
    expect(isValidDay('26-01-01')).toBe(false);
  });

  it('ignores an invalid date in the URL instead of sending it', async () => {
    const api = spied([item(1)]);
    await renderAt(api, '/app/meetings?from=2026-02-30&to=0999-01-01');
    await screen.findByRole('link', { name: 'Meeting 1' });
    expect(api.list.mock.calls[0]![0].from).toBeUndefined();
    expect(api.list.mock.calls[0]![0].to).toBeUndefined();
  });
});

describe('search query rules', () => {
  it('needs a word of at least 2 letters or digits', () => {
    for (const bad of ['a', '?!', 'x y', ' 1 ']) expect(isSearchable(bad)).toBe(false);
    for (const ok of ['ab', 'İs', '42', 'x yy']) expect(isSearchable(ok)).toBe(true);
  });

  it.each(['a', '?!', 'x y'])('shows an inline message for "%s" and does not ask the server', async (q) => {
    const api = spied([item(1)]);
    await renderAt(api);
    await screen.findByRole('link', { name: 'Meeting 1' });
    submit(q);
    expect((await screen.findByRole('alert')).textContent).toBe('Type at least 2 letters or digits.');
    expect(api.search).not.toHaveBeenCalled();
  });

  it('a too-short query in the URL shows the hint without a request or a retry loop', async () => {
    const api = spied([item(1)]);
    await renderAt(api, '/app/meetings?q=a');
    expect((await screen.findByRole('alert')).textContent).toBe('Type at least 2 letters or digits.');
    expect(api.search).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('maps a server 400 to the same hint, never to the retry state', async () => {
    const api = spied([item(1)]);
    api.search.mockRejectedValue(fail(400));
    await renderAt(api);
    await screen.findByRole('link', { name: 'Meeting 1' });
    submit('abc');
    expect((await screen.findByRole('alert')).textContent).toBe('Type at least 2 letters or digits.');
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('keeps the search box in step with the URL on Back and Forward', async () => {
    const api = spied([item(1)]);
    const { router } = await renderAt(api, '/app/meetings?q=istanbul');
    const box = (await screen.findByLabelText('Search your meetings')) as HTMLInputElement;
    expect(box.value).toBe('istanbul');
    await act(async () => {
      await router.navigate('/app/meetings?q=ankara');
    });
    await waitFor(() => expect(box.value).toBe('ankara'));
    await act(async () => {
      await router.navigate('/app/meetings');
    });
    await waitFor(() => expect(box.value).toBe(''));
  });
});

describe('rename without a change', () => {
  it('Enter on the unchanged automatic title closes the field without a request', async () => {
    const api = spied([item(1, { title: 'Auto title', customTitle: false })]);
    await renderAt(api);
    await screen.findByRole('link', { name: 'Auto title' });
    fireEvent.click(screen.getByRole('button', { name: 'Rename Auto title' }));
    fireEvent.submit(screen.getByLabelText('Meeting title').closest('form')!);
    expect(screen.queryByLabelText('Meeting title')).toBeNull();
    expect(api.rename).not.toHaveBeenCalled();
  });
});

describe('focus after a delete', () => {
  it('moves to the next meeting, or the heading when none is left', async () => {
    const api = spied([item(1, { startedAt: '2026-11-12T10:00:00.000Z' }), item(2, { startedAt: '2026-11-11T10:00:00.000Z' })]);
    await renderAt(api);
    await screen.findByRole('link', { name: 'Meeting 1' });
    fireEvent.click(screen.getByRole('button', { name: 'Delete Meeting 1' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete meeting' }));
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Meeting 1' })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Meeting 2' })));
    fireEvent.click(screen.getByRole('button', { name: 'Delete Meeting 2' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete meeting' }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 })));
  });
});

describe('stale answers and cursors', () => {
  it('ignores an old filter response that arrives after the filter changed', async () => {
    const api = spied([item(1, { title: 'Turkish one' }), item(2, { title: 'German one', sourceLanguage: 'de', targetLanguage: 'fr' })]);
    const slow = deferred<SessionListResponse>();
    api.list.mockImplementationOnce(() => slow.promise);
    await renderAt(api);
    await screen.findByLabelText('Language');
    fireEvent.change(screen.getByLabelText('Language'), { target: { value: 'de' } });
    await screen.findByRole('link', { name: 'German one' });
    slow.resolve({ items: [item(1, { title: 'Turkish one' }) as SessionListItem], nextCursor: null });
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByRole('link', { name: 'Turkish one' })).toBeNull();
    expect(screen.getByRole('link', { name: 'German one' })).toBeTruthy();
  });

  it('starts from the first page again (no cursor) after a filter change that follows Load more', async () => {
    const api = spied(Array.from({ length: 25 }, (_, i) => item(i + 1, { startedAt: `2026-11-${String(i + 1).padStart(2, '0')}T10:00:00.000Z` })));
    await renderAt(api);
    await waitFor(() => expect(screen.getAllByRole('link', { name: /Meeting/ })).toHaveLength(20));
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await waitFor(() => expect(screen.getAllByRole('link', { name: /Meeting/ })).toHaveLength(25));
    expect(api.list.mock.calls[1]![0].cursor).toBe('c20');
    fireEvent.change(screen.getByLabelText('Language'), { target: { value: 'tr' } });
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(3));
    expect(api.list.mock.calls[2]![0].cursor).toBeNull();
    expect(api.list.mock.calls[2]![0].language).toBe('tr');
  });
});

describe('usePaged', () => {
  it('loadMore called twice in a row asks for the next page once', async () => {
    const fetchPage = vi.fn(async (cursor: string | null) =>
      cursor === null ? { items: [1], nextCursor: 'n1' } : { items: [2], nextCursor: null },
    );
    const { result } = renderHook(() => usePaged('k', fetchPage));
    await waitFor(() => expect(result.current.state.status).toBe('ready'));
    act(() => {
      result.current.loadMore();
      result.current.loadMore();
    });
    await waitFor(() => expect(result.current.state.items).toEqual([1, 2]));
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(fetchPage).toHaveBeenLastCalledWith('n1', expect.anything());
  });

  it('drops a load-more answer that belongs to an older key', async () => {
    const more = deferred<{ items: number[]; nextCursor: string | null }>();
    const fetchPage = vi.fn(async (cursor: string | null) => (cursor === null ? { items: [1], nextCursor: 'n1' } : more.promise));
    const { result, rerender } = renderHook(({ k }) => usePaged(k, fetchPage), { initialProps: { k: 'a' } });
    await waitFor(() => expect(result.current.state.status).toBe('ready'));
    act(() => result.current.loadMore());
    rerender({ k: 'b' });
    await waitFor(() => expect(result.current.state.status).toBe('ready'));
    more.resolve({ items: [99], nextCursor: null });
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.state.items).toEqual([1]);
  });
});

describe('stale results and the hint', () => {
  it('hides the previous results while the too-short hint is shown', async () => {
    const api = spied([item(1)]);
    api.search.mockResolvedValue({
      items: [{ sessionId: 's1', sessionTitle: 'Meeting 1', sessionStartedAt: '2026-11-10T10:00:00.000Z', kind: 'segment', segmentId: 'seg-1', startMs: 1000, language: 'tr', notesField: null, snippet: 'istanbul', highlights: [[0, 8]] }],
      nextCursor: null,
    });
    await renderAt(api);
    await screen.findByRole('link', { name: 'Meeting 1' });
    submit('istanbul');
    await screen.findByText('1 result');
    submit('a');
    expect((await screen.findByRole('alert')).textContent).toBe('Type at least 2 letters or digits.');
    expect(screen.queryByText('1 result')).toBeNull();
    expect(document.querySelector('.meetings-hit')).toBeNull();
  });
});

describe('filters on a narrow screen', () => {
  const original = window.matchMedia;
  beforeEach(() => {
    window.matchMedia = ((query: string) => ({
      matches: query.includes('max-width'),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    })) as unknown as typeof window.matchMedia;
  });
  afterEach(() => {
    window.matchMedia = original;
  });

  it('folds the filters into a closed "Filters" disclosure when none is active', async () => {
    await renderAt(spied([item(1)]));
    await screen.findByRole('link', { name: 'Meeting 1' });
    const details = screen.getByText('Filters').closest('details')!;
    expect(details.open).toBe(false);
    expect(within(details).queryByText(/active/)).toBeNull();
    fireEvent.click(screen.getByText('Filters'));
    details.open = true;
    fireEvent(details, new Event('toggle'));
    await waitFor(() => expect(details.open).toBe(true));
  });

  it('opens by itself and shows the count when a filter is active', async () => {
    await renderAt(spied([item(1)]), '/app/meetings?language=tr&from=2026-11-01');
    await screen.findByRole('link', { name: 'Meeting 1' });
    const details = screen.getByText('Filters').closest('details')!;
    expect(details.open).toBe(true);
    expect(within(details).getByText('2 active')).toBeTruthy();
    expect((screen.getByLabelText('Language') as HTMLSelectElement).value).toBe('tr');
  });

  it('keeps the search button reachable by its name', async () => {
    await renderAt(spied([item(1)]));
    expect(await screen.findByRole('button', { name: 'Search' })).toBeTruthy();
  });
});

describe('focus returns to the opener when a dialog closes', () => {
  it.each(['Keep it', 'Escape'])('delete dialog closed with %s', async (how) => {
    await renderAt(spied([item(1, { title: 'Budget' })]));
    await screen.findByRole('link', { name: 'Budget' });
    const trash = screen.getByRole('button', { name: 'Delete Budget' });
    trash.focus();
    fireEvent.click(trash);
    const dialog = screen.getByRole('alertdialog');
    if (how === 'Escape') fireEvent.keyDown(dialog, { key: 'Escape' });
    else fireEvent.click(within(dialog).getByRole('button', { name: 'Keep it' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(document.activeElement).toBe(trash);
  });
});
