import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import type { LanguageCode } from '@p01/shared';
import { GlassPanel } from '../../components/GlassPanel';
import { Icon } from '../../components/Icon';
import { copy } from '../../copy/copy';
import { endReasonText, languageLabel } from '../../copy/messages';
import { variantOf, type NotesView } from '../../state/notes';
import { SpeakersBar } from '../../speakers/SpeakersBar';
import { formatClock } from '../../state/session-store';
import { ButtonLink } from '../button-link';
import { Notices } from '../live/Notices';
import { TranscriptStream } from '../live/TranscriptStream';
import { useMeetingContext } from '../meeting-context';
import { Downloads } from './Downloads';
import { NotesColumn } from './NotesColumn';
import { NotesExports } from './NotesExports';
import { NotesLanguageSwitch } from './NotesLanguageSwitch';
import { PrintNotes } from './PrintNotes';
import './ended.css';

/** After the meeting: facts, notes (with language switch and retry), downloads and the transcript. */
export function EndedView() {
  const meeting = useMeetingContext();
  const { state, config } = meeting;
  const sessionConfig = state.config;
  const info = state.notes;
  const languages = config?.languages;
  const titleId = useId();
  const notesTitleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);

  // /app/meeting/:id?segment=<segmentId> (a search hit): open the transcript and scroll to that sentence.
  const [searchParams] = useSearchParams();
  const targetSegment = searchParams.get('segment');
  const transcript = useRef<HTMLDetailsElement>(null);
  const targetMs = Number(searchParams.get('t'));
  const hasTarget = targetSegment !== null && state.segments.some((segment) => segment.id === targetSegment);
  // Opens the transcript and scrolls to one sentence; returns a cleanup that clears the marker.
  const revealSegment = useCallback((segmentId: string): (() => void) => {
    const details = transcript.current;
    if (!details) return () => undefined;
    details.open = true;
    const frame = requestAnimationFrame(() => {
      const row = Array.from(details.querySelectorAll<HTMLElement>('[data-segment-id]')).find((el) => el.dataset.segmentId === segmentId);
      if (!row) return;
      details.querySelectorAll<HTMLElement>('[data-target]').forEach((el) => delete el.dataset.target);
      row.dataset.target = 'true';
      row.scrollIntoView?.({ block: 'center' });
    });
    return () => {
      cancelAnimationFrame(frame);
      details.querySelectorAll<HTMLElement>('[data-target]').forEach((el) => delete el.dataset.target);
    };
  }, []);
  useEffect(() => {
    if (!hasTarget || targetSegment === null) return;
    return revealSegment(targetSegment);
  }, [hasTarget, targetSegment, revealSegment]);
  // A speaker chip in the notes: same landing as a search hit.
  const jumpToSegment = useCallback((id: string) => void revealSegment(id), [revealSegment]);

  const primaryLanguage: LanguageCode | null = info?.variants[0]?.language ?? sessionConfig?.notesLanguages[0] ?? null;
  // The two meeting languages (or one, if the pair is degenerate), plus any variant that already exists.
  const offered = useMemo(() => {
    const codes: LanguageCode[] = [];
    const add = (code: LanguageCode | undefined) => {
      if (code && !codes.includes(code)) codes.push(code);
    };
    add(primaryLanguage ?? undefined);
    add(sessionConfig?.sourceLanguage);
    add(sessionConfig?.targetLanguage);
    for (const variant of info?.variants ?? []) add(variant.language);
    return codes;
  }, [primaryLanguage, sessionConfig, info]);

  const [view, setView] = useState<NotesView>(primaryLanguage ?? 'both');
  // The primary language can arrive after the first render (a session opened from a link).
  useEffect(() => {
    if (primaryLanguage) setView((current) => (current === 'both' || offered.includes(current) ? current : primaryLanguage));
  }, [primaryLanguage, offered]);

  const shown: LanguageCode[] = view === 'both' ? offered.slice(0, 2) : [view];
  const primary = primaryLanguage ? variantOf(info, primaryLanguage) : null;

  const changeView = (next: NotesView) => {
    setView(next);
    const wanted = next === 'both' ? offered.slice(0, 2) : [next];
    for (const language of wanted) {
      if (language === primaryLanguage) continue;
      const variant = variantOf(state.notes, language);
      if (!variant || variant.status === 'not_started') meeting.requestNotesLanguage(language);
    }
  };

  const anyPending = shown.some((language) => variantOf(info, language)?.status === 'pending' && !state.finalNotes[language]);
  const anyReady = (info?.variants ?? []).some((variant) => variant.status === 'ready' && state.finalNotes[variant.language]);
  const interrupted = state.phase === 'failed';
  const reason = endReasonText(state.ended?.reason ?? null);
  const duration = state.ended ? formatClock(state.ended.durationMs) : null;
  const segmentCount = state.ended?.segmentCount ?? state.segments.length;
  const pair =
    sessionConfig && sessionConfig.sourceLanguage !== sessionConfig.targetLanguage
      ? `${languageLabel(sessionConfig.sourceLanguage, languages)} ${sessionConfig.bidirectional ? '⇄' : '→'} ${languageLabel(sessionConfig.targetLanguage, languages)}`
      : null;
  const speakerPass = info?.speakerPass === 'running';
  const ready = primary?.status === 'ready' && !anyPending;

  // Print view: mounted only while printing, so it never doubles the notes in the page.
  const [printing, setPrinting] = useState(false);
  useEffect(() => {
    if (!printing) return;
    const done = () => setPrinting(false);
    window.addEventListener('afterprint', done);
    window.print();
    return () => window.removeEventListener('afterprint', done);
  }, [printing]);
  const printNotes =
    (view !== 'both' ? state.finalNotes[view] : null) ??
    (primaryLanguage ? state.finalNotes[primaryLanguage] : null) ??
    Object.values(state.finalNotes)[0] ??
    null;
  const printLanguages = sessionConfig
    ? [...new Set([sessionConfig.sourceLanguage, sessionConfig.targetLanguage])]
        .map((code) => languageLabel(code, languages))
        .join(sessionConfig.bidirectional ? ' ⇄ ' : ' → ')
    : null;

  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);

  return (
    <div className="ended">
      {printing ? (
        <PrintNotes
          notes={printNotes}
          segments={state.segments}
          languages={printLanguages}
          startedAt={state.startedAt}
          durationMs={state.ended?.durationMs ?? null}
        />
      ) : null}
      {targetSegment !== null && !hasTarget && Number.isFinite(targetMs) && searchParams.has('t') ? (
        <p className="ended__moment" role="status">
          <Icon name="clock" size={18} />
          {copy.end.momentNotShown(formatClock(targetMs))}
        </p>
      ) : null}
      <header className="ended__header">
        <div>
          <h1 id={titleId} ref={heading} tabIndex={-1} className="ended__title">
            {interrupted ? copy.end.failed : copy.end.title}
          </h1>
          {reason ? <p className="ended__reason">{reason}</p> : null}
          <dl className="ended__facts">
            {duration ? (
              <div>
                <dt>{copy.end.duration}</dt>
                <dd>{duration}</dd>
              </div>
            ) : null}
            <div>
              <dt className="visually-hidden">{copy.end.segmentCount}</dt>
              <dd>{copy.end.segmentCountLabel(segmentCount)}</dd>
            </div>
            {pair ? (
              <div>
                <dt className="visually-hidden">{copy.setup.language}</dt>
                <dd>{pair}</dd>
              </div>
            ) : null}
          </dl>
        </div>
        <ButtonLink to="/app/new" variant="primary" size="lg">
          <Icon name="plus" size={20} />
          {copy.actions['new-session']}
        </ButtonLink>
      </header>

      <Notices
        notices={state.notices}
        onAction={{ 'new-session': meeting.newSession, reload: () => window.location.reload() }}
      />

      <p className="visually-hidden" role="status">
        {ready ? copy.notes.ready : speakerPass ? copy.notes.speakerPassAnnouncement : anyPending ? copy.notes.pendingAnnouncement : ''}
      </p>

      {meeting.speakers.roots.length > 0 ? (
        <SpeakersBar speakers={meeting.speakers} onRename={meeting.renameSpeaker} onMerge={meeting.mergeSpeakers} />
      ) : null}

      <div className="ended__grid">
        <GlassPanel
          as="section"
          strength="strong"
          className="ended__notes"
          aria-labelledby={notesTitleId}
          aria-busy={anyPending || speakerPass}
        >
          <div className="ended__notes-head">
            <h2 id={notesTitleId}>{copy.notes.title}</h2>
            {anyReady && primary?.status === 'ready' ? (
              <button type="button" className="ended__link" onClick={meeting.regenerateNotes}>
                <Icon name="refresh-cw" size={16} />
                {copy.notes.regenerate}
              </button>
            ) : null}
          </div>
          {state.notesStale && anyReady ? (
            <div className="nfail" data-tone="info" role="status" data-testid="notes-stale">
              <Icon name="info" size={20} />
              <div className="nfail__text">
                <span>{copy.notes.staleSpeakers}</span>
                <button type="button" className="ended__link" onClick={meeting.regenerateNotes}>
                  <Icon name="refresh-cw" size={16} />
                  {copy.notes.staleSpeakersAction}
                </button>
              </div>
            </div>
          ) : null}
          <NotesLanguageSwitch
            options={offered.map((code) => ({ code, label: languageLabel(code, languages) }))}
            value={view}
            onChange={changeView}
          />
          <div className="ended__columns" data-columns={shown.length}>
            {shown.map((language) => (
              <div key={language} className="ended__column" lang={language}>
                {shown.length > 1 ? (
                  <p className="ended__column-label">{languageLabel(language, languages)}</p>
                ) : null}
                <NotesColumn
                  language={language}
                  isPrimary={language === primaryLanguage}
                  variant={variantOf(info, language)}
                  notes={state.finalNotes[language] ?? null}
                  primary={primary}
                  liveNotes={state.liveNotes}
                  languages={languages}
                  segments={state.segments}
                  speakerPass={speakerPass && language === primaryLanguage}
                  onJumpToSegment={jumpToSegment}
                  onRegenerate={meeting.regenerateNotes}
                  onRetryLanguage={meeting.requestNotesLanguage}
                />
              </div>
            ))}
          </div>
        </GlassPanel>

        <aside className="ended__side" aria-label={copy.end.downloadsTitle}>
          <GlassPanel strength="strong" className="ended__downloads">
            <h2>{copy.end.downloadsTitle}</h2>
            <Downloads
              downloads={state.downloads}
              view={view}
              notesReady={anyReady}
              onPrintPdf={() => setPrinting(true)}
            />
            <NotesExports notes={printNotes} segments={state.segments} />
          </GlassPanel>
        </aside>
      </div>

      {state.segments.length > 0 ? (
        <details className="ended__transcript" ref={transcript}>
          <summary>
            <span>{copy.end.transcriptToggle}</span>
            <Icon name="chevron-down" size={18} />
          </summary>
          <div className="ended__transcript-body">
            <TranscriptStream
              segments={state.segments}
              partial={state.partial}
              draft={state.draft}
              gaps={state.gaps}
              languages={languages}
              session={sessionConfig}
              mode="finished"
            />
          </div>
        </details>
      ) : null}
    </div>
  );
}
