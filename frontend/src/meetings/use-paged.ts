import { useCallback, useEffect, useRef, useState } from 'react';

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface PagedState<T> {
  status: 'loading' | 'ready' | 'error';
  items: T[];
  nextCursor: string | null;
  /** The error of the first page (status "error") or of "load more" (status stays "ready"). */
  error: unknown;
  loadingMore: boolean;
  moreError: unknown;
}

const INITIAL: PagedState<never> = { status: 'loading', items: [], nextCursor: null, error: null, loadingMore: false, moreError: null };

/**
 * Cursor-paged list. A new `key` (query or filters changed) drops the old rows and reloads;
 * answers that arrive for an older key are ignored, so fast typing or clicking cannot show stale rows.
 */
export function usePaged<T>(key: string, fetchPage: (cursor: string | null, signal: AbortSignal) => Promise<Page<T>>) {
  const [state, setState] = useState<PagedState<T>>(INITIAL);
  const fetchRef = useRef(fetchPage);
  fetchRef.current = fetchPage;
  const generation = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const mine = ++generation.current;
    controller.current?.abort();
    const ctl = new AbortController();
    controller.current = ctl;
    setState(INITIAL);
    fetchRef
      .current(null, ctl.signal)
      .then((page) => {
        if (mine !== generation.current) return;
        setState({ ...INITIAL, status: 'ready', items: page.items, nextCursor: page.nextCursor });
      })
      .catch((error: unknown) => {
        if (mine !== generation.current || ctl.signal.aborted) return;
        setState({ ...INITIAL, status: 'error', error });
      });
    return () => ctl.abort();
  }, [key, attempt]);

  const stateRef = useRef(state);
  stateRef.current = state;

  const loadMore = useCallback(() => {
    const current = stateRef.current;
    if (current.status !== 'ready' || !current.nextCursor || current.loadingMore) return;
    const mine = generation.current;
    const cursor = current.nextCursor;
    // Set synchronously so a double click cannot start two requests.
    stateRef.current = { ...current, loadingMore: true, moreError: null };
    setState(stateRef.current);
    const signal = controller.current?.signal ?? new AbortController().signal;
    fetchRef
      .current(cursor, signal)
      .then((page) => {
        if (mine !== generation.current) return;
        setState((cur) => ({ ...cur, items: [...cur.items, ...page.items], nextCursor: page.nextCursor, loadingMore: false }));
      })
      .catch((moreError: unknown) => {
        if (mine !== generation.current || signal.aborted) return;
        setState((cur) => ({ ...cur, loadingMore: false, moreError }));
      });
  }, []);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  const patch = useCallback((fn: (items: T[]) => T[]) => setState((s) => ({ ...s, items: fn(s.items) })), []);

  return { state, loadMore, reload, patch };
}
