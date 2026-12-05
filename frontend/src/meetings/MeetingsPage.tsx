import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { LANGUAGE_CODES, MAX_SEARCH_QUERY_LENGTH, SEARCH_DEFAULT_LIMIT, SESSION_LIST_DEFAULT_LIMIT, type LanguageCode, type SessionListItem } from '@p01/shared';
import { Button } from '../components/Button';
import { GlassPanel } from '../components/GlassPanel';
import { Icon, type IconName } from '../components/Icon';
import { Toast } from '../components/Toast';
import { copy, languageNames } from '../copy/copy';
import { ButtonLink } from '../meeting/button-link';
import { useMeetingServices } from '../meeting/meeting-context';
import { DeleteMeetingDialog } from './DeleteMeetingDialog';
import { isUnavailable, statusOf } from './errors';
import { codePointLength, isSearchable, isValidDay, localDayStartIso } from './format';
import { MeetingRow } from './MeetingRow';
import { SearchHitItem } from './SearchResults';
import { usePaged } from './use-paged';
import './meetings.css';

const isLanguage = (value: string | null): value is LanguageCode => LANGUAGE_CODES.includes(value as LanguageCode);
const isDate = (value: string | null): value is string => !!value && isValidDay(value);

/** True on narrow screens (the filters collapse there). No matchMedia (old test envs) counts as wide. */
function useNarrow(): boolean {
  const query = '(max-width: 520px)';
  const [narrow, setNarrow] = useState(() => (typeof window.matchMedia === 'function' ? window.matchMedia(query).matches : false));
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(query);
    const update = () => setNarrow(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  return narrow;
}

function StateBlock({ icon, title, children, role }: { icon: IconName; title: string; children?: ReactNode; role?: 'alert' | 'status' }) {
  return (
    <div className="meetings-state" role={role}>
      <span className="meetings-state__icon" aria-hidden="true">
        <Icon name={icon} size={22} />
      </span>
      <p className="meetings-state__title">{title}</p>
      {children}
    </div>
  );
}

function Skeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label}>
      <ul className="meetings-list meetings-skeleton" aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <li key={i} className="meetings-row meetings-skeleton__row">
            <div className="meetings-row__main">
              <span className="meetings-skeleton__bar" style={{ width: `${60 - i * 10}%` }} />
              <span className="meetings-skeleton__bar meetings-skeleton__bar--thin" style={{ width: '40%' }} />
            </div>
          </li>
        ))}
      </ul>
      <span className="visually-hidden">{label}</span>
    </div>
  );
}

/** /app/meetings: the past meetings list with filters, or search results when a query is set. */
export default function MeetingsPage() {
  const { meetings: api } = useMeetingServices();
  const [params, setParams] = useSearchParams();
  const query = (params.get('q') ?? '').trim();
  const rawFrom = params.get('from');
  const rawTo = params.get('to');
  const rawLanguage = params.get('language');
  const from = isDate(rawFrom) ? rawFrom : '';
  const to = isDate(rawTo) ? rawTo : '';
  const language = isLanguage(rawLanguage) ? rawLanguage : '';
  const searching = query.length > 0;
  const searchable = searching && isSearchable(query);
  const dateOrderError = from && to && from > to ? copy.meetings.dateOrder : undefined;

  const [draft, setDraft] = useState(query);
  // Back/Forward or a menu click changes the URL query: the box follows it.
  useEffect(() => setDraft(query), [query]);
  const listRef = useRef<HTMLUListElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [focusAt, setFocusAt] = useState<number | null>(null);
  const [queryError, setQueryError] = useState<string | undefined>();
  const [notice, setNotice] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<SessionListItem | null>(null);
  const inputId = useId();

  const listKey = searching ? '' : `list|${from}|${to}|${language}|${dateOrderError ? 'bad' : ''}`;
  const list = usePaged<SessionListItem>(listKey, (cursor, signal) =>
    searching || dateOrderError
      ? Promise.resolve({ items: [], nextCursor: null })
      : api.list(
          {
            cursor,
            limit: SESSION_LIST_DEFAULT_LIMIT,
            // Local midnight to local midnight: rows show local times, so the filter must cut there.
            from: from ? localDayStartIso(from) : undefined,
            to: to ? localDayStartIso(to, 1) : undefined,
            language: language || undefined,
          },
          signal,
        ),
  );
  const found = usePaged(searchable ? `search|${query}` : '', (cursor, signal) =>
    searchable ? api.search({ q: query, cursor, limit: SEARCH_DEFAULT_LIMIT }, signal) : Promise.resolve({ items: [], nextCursor: null }),
  );

  const setFilter = useCallback(
    (name: 'from' | 'to' | 'language', value: string) => {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (value) next.set(name, value);
          else next.delete(name);
          return next;
        },
        { replace: true },
      );
    },
    [setParams],
  );

  const submitSearch = (event: FormEvent) => {
    event.preventDefault();
    const q = draft.trim();
    if (q && !isSearchable(q)) {
      setQueryError(copy.meetings.queryTooShort);
      return;
    }
    if (codePointLength(q) > MAX_SEARCH_QUERY_LENGTH) {
      setQueryError(copy.meetings.searchTooLong(MAX_SEARCH_QUERY_LENGTH));
      return;
    }
    setQueryError(undefined);
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (q) next.set('q', q);
        else next.delete('q');
        return next;
      },
      { replace: false },
    );
  };

  const clearSearch = () => {
    setDraft('');
    setQueryError(undefined);
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete('q');
      return next;
    });
  };

  // Runs after the row is gone from the DOM, so the focus cannot land on the removed row.
  const itemCount = list.state.items.length;
  useEffect(() => {
    if (focusAt === null) return;
    const links = listRef.current?.querySelectorAll<HTMLElement>('.meetings-row__link');
    const next = links && links.length > 0 ? links[Math.min(focusAt, links.length - 1)] : null;
    (next ?? headingRef.current)?.focus();
    setFocusAt(null);
  }, [focusAt, itemCount]);

  const filtered = Boolean(from || to || language);
  const activeFilters = [from, to, language].filter(Boolean).length;
  const narrow = useNarrow();
  const [filtersOpen, setFiltersOpen] = useState(activeFilters > 0);
  useEffect(() => {
    if (activeFilters > 0) setFiltersOpen(true);
  }, [activeFilters]);
  const active = searching ? found : list;
  const unavailable = active.state.status === 'error' && isUnavailable(active.state.error);

  const queryHint = (
    <StateBlock icon="search" title={copy.meetings.queryTooShort} role="alert" />
  );

  const body = (() => {
    const s = active.state;
    if (dateOrderError && !searching) return null;
    // A query the draft box rejected: the message sits under the box, the old results would only mislead.
    if (queryError) return null;
    if (searching && !searchable) return queryHint;
    if (s.status === 'loading') return <Skeleton label={searching ? copy.meetings.searching : copy.meetings.listLoading} />;
    if (s.status === 'error') {
      // The server refused the query itself (400): say what to change instead of offering a retry that cannot work.
      if (searching && statusOf(s.error) === 400) return queryHint;
      if (unavailable) {
        return (
          <StateBlock icon="database" title={copy.meetings.unavailableTitle} role="status">
            <p className="meetings-state__body">{copy.meetings.unavailableBody}</p>
          </StateBlock>
        );
      }
      return (
        <StateBlock icon="wifi-off" title={searching ? copy.meetings.searchErrorTitle : copy.meetings.errorTitle} role="alert">
          <p className="meetings-state__body">{copy.meetings.errorBody}</p>
          <Button variant="secondary" onClick={active.reload}>
            {copy.meetings.retry}
          </Button>
        </StateBlock>
      );
    }
    if (s.items.length === 0) {
      if (searching) {
        return (
          <StateBlock icon="search" title={copy.meetings.noHitsTitle} role="status">
            <p className="meetings-state__body">{copy.meetings.noHitsBody}</p>
          </StateBlock>
        );
      }
      return filtered ? (
        <StateBlock icon="clock" title={copy.meetings.emptyFilteredTitle} role="status">
          <p className="meetings-state__body">{copy.meetings.emptyFilteredBody}</p>
        </StateBlock>
      ) : (
        <StateBlock icon="clock" title={copy.meetings.emptyTitle} role="status">
          <p className="meetings-state__body">{copy.meetings.emptyBody}</p>
          <ButtonLink to="/app/new" variant="primary">
            <Icon name="plus" size={18} />
            {copy.meetings.newMeeting}
          </ButtonLink>
        </StateBlock>
      );
    }
    return (
      <>
        {searching ? (
          <p className="meetings-count" role="status">
            {copy.meetings.resultCount(found.state.items.length, found.state.nextCursor !== null)}
          </p>
        ) : null}
        <ul ref={listRef} className="meetings-list" aria-label={searching ? 'Search results' : copy.meetings.title}>
          {searching
            ? found.state.items.map((hit, i) => <SearchHitItem key={`${hit.sessionId}-${hit.kind}-${hit.segmentId ?? 'x'}-${i}`} hit={hit} />)
            : list.state.items.map((m) => (
                <MeetingRow
                  key={m.sessionId}
                  meeting={m}
                  api={api}
                  onRenamed={(id, title, customTitle) => list.patch((items) => items.map((x) => (x.sessionId === id ? { ...x, title, customTitle } : x)))}
                  onDelete={setDeleting}
                  onNotice={setNotice}
                />
              ))}
        </ul>
        {s.moreError ? (
          <p className="meetings-more-error" role="alert">
            {copy.meetings.loadMoreFailed}
          </p>
        ) : null}
        {s.nextCursor ? (
          <div className="meetings-more">
            <Button variant="secondary" loading={s.loadingMore} onClick={active.loadMore}>
              {s.loadingMore ? copy.meetings.loadingMore : s.moreError ? copy.meetings.retry : copy.meetings.loadMore}
            </Button>
          </div>
        ) : null}
      </>
    );
  })();

  return (
    <div className="meetings">
      <header className="meetings__head">
        <div>
          <h1 className="meetings__title" ref={headingRef} tabIndex={-1}>{copy.meetings.title}</h1>
          <p className="meetings__lead">{copy.meetings.lead}</p>
        </div>
        <ButtonLink to="/app/new" variant="primary">
          <Icon name="plus" size={18} />
          {copy.meetings.newMeeting}
        </ButtonLink>
      </header>

      {notice ? (
        <div className="meetings__notice">
          <Toast tone="success" onDismiss={() => setNotice(null)}>
            {notice}
          </Toast>
        </div>
      ) : null}

      <GlassPanel strength="strong" className="meetings__panel">
        <form className="meetings-search" role="search" onSubmit={submitSearch} noValidate>
          <label className="meetings-search__label" htmlFor={inputId}>
            {copy.meetings.searchLabel}
          </label>
          <div className="meetings-search__row">
            <div className="meetings-search__field">
              <Icon name="search" size={18} className="meetings-search__icon" />
              <input
                id={inputId}
                type="search"
                className="meetings-search__input"
                value={draft}
                placeholder={copy.meetings.searchPlaceholder}
                autoComplete="off"
                aria-invalid={queryError ? true : undefined}
                aria-describedby={queryError ? `${inputId}-error` : undefined}
                onChange={(e) => {
                  setDraft(e.target.value);
                  setQueryError(undefined);
                }}
              />
            </div>
            <Button variant="primary" type="submit" className="meetings-search__submit">
              <Icon name="search" size={18} className="meetings-search__submit-icon" />
              <span className="meetings-search__submit-label">{copy.meetings.searchSubmit}</span>
            </Button>
            {searching ? (
              <Button variant="ghost" onClick={clearSearch}>
                {copy.meetings.searchClear}
              </Button>
            ) : null}
          </div>
          {queryError ? (
            <p id={`${inputId}-error`} className="meetings-search__error" role="alert">
              {queryError}
            </p>
          ) : null}
        </form>

        {searching ? null : narrow ? (
          <details
            className="meetings-filters-box"
            open={filtersOpen}
            onToggle={(e) => setFiltersOpen((e.currentTarget as HTMLDetailsElement).open)}
          >
            <summary className="meetings-filters-box__summary">
              <span>{copy.meetings.filters}</span>
              {activeFilters > 0 ? <span className="meetings-filters-box__count">{copy.meetings.filtersActive(activeFilters)}</span> : null}
              <Icon name="chevron-down" size={18} />
            </summary>
          <fieldset className="meetings-filters">
            <legend className="visually-hidden">{copy.meetings.filtersLabel}</legend>
            <label className="meetings-filters__item">
              <span>{copy.meetings.from}</span>
              <input type="date" value={from} max={to || undefined} onChange={(e) => setFilter('from', e.target.value)} />
            </label>
            <label className="meetings-filters__item">
              <span>{copy.meetings.to}</span>
              <input type="date" value={to} min={from || undefined} onChange={(e) => setFilter('to', e.target.value)} />
            </label>
            <label className="meetings-filters__item">
              <span>{copy.meetings.language}</span>
              <select value={language} onChange={(e) => setFilter('language', e.target.value)}>
                <option value="">{copy.meetings.anyLanguage}</option>
                {LANGUAGE_CODES.map((code) => (
                  <option key={code} value={code}>
                    {languageNames[code]}
                  </option>
                ))}
              </select>
            </label>
            {filtered ? (
              <Button variant="ghost" onClick={() => setParams({}, { replace: true })}>
                {copy.meetings.clearFilters}
              </Button>
            ) : null}
          </fieldset>
          </details>
        ) : (
          <fieldset className="meetings-filters">
            <legend className="visually-hidden">{copy.meetings.filtersLabel}</legend>
            <label className="meetings-filters__item">
              <span>{copy.meetings.from}</span>
              <input type="date" value={from} max={to || undefined} onChange={(e) => setFilter('from', e.target.value)} />
            </label>
            <label className="meetings-filters__item">
              <span>{copy.meetings.to}</span>
              <input type="date" value={to} min={from || undefined} onChange={(e) => setFilter('to', e.target.value)} />
            </label>
            <label className="meetings-filters__item">
              <span>{copy.meetings.language}</span>
              <select value={language} onChange={(e) => setFilter('language', e.target.value)}>
                <option value="">{copy.meetings.anyLanguage}</option>
                {LANGUAGE_CODES.map((code) => (
                  <option key={code} value={code}>
                    {languageNames[code]}
                  </option>
                ))}
              </select>
            </label>
            {filtered ? (
              <Button variant="ghost" onClick={() => setParams({}, { replace: true })}>
                {copy.meetings.clearFilters}
              </Button>
            ) : null}
          </fieldset>
        )}
        {dateOrderError && !searching ? (
          <p className="meetings-search__error" role="alert">
            {dateOrderError}
          </p>
        ) : null}

        <div className="meetings__results" aria-busy={active.state.status === 'loading' ? true : undefined}>
          {body}
        </div>
      </GlassPanel>

      {deleting ? (
        <DeleteMeetingDialog
          meeting={deleting}
          api={api}
          onClose={() => setDeleting(null)}
          onDeleted={() => {
            const id = deleting.sessionId;
            const at = list.state.items.findIndex((x) => x.sessionId === id);
            list.patch((items) => items.filter((x) => x.sessionId !== id));
            setDeleting(null);
            // The delete button is gone: focus the next meeting (or the heading) so keyboard users keep their place.
            setFocusAt(Math.max(at, 0));
            setNotice(copy.meetings.deleted);
          }}
        />
      ) : null}
    </div>
  );
}
