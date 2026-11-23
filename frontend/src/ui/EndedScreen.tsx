import { useEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import type { LanguageCode, LanguageInfo, SegmentId } from '@p01/shared';
import type { Meeting } from '../state/use-meeting';
import { notesDownloadUrl, variantOf, type NotesView } from '../state/notes';
import { copy } from './copy';
import { EndAside, EndHeading } from './EndPanel';
import { languageLabel } from './messages';
import { NotesPanel } from './NotesPanel';
import { Segmented } from './Segmented';
import { TranscriptView } from './TranscriptView';
import { useMediaQuery } from './use-media-query';

export interface EndedScreenProps {
  meeting: Meeting;
  languages?: readonly LanguageInfo[];
  headingRef?: Ref<HTMLHeadingElement>;
  banners?: ReactNode;
}

/** Ended / interrupted session: heading, notes (draft -> final), side column and the finished transcript. */
export function EndedScreen({ meeting, languages, headingRef, banners }: EndedScreenProps) {
  const { state } = meeting;
  const failed = state.phase === 'failed';
  const config = state.config;
  const primary: LanguageCode =
    state.notes?.variants[0]?.language ?? config?.notesLanguages[0] ?? config?.targetLanguage ?? 'en';
  const other: LanguageCode | null = config
    ? config.sourceLanguage === primary ? config.targetLanguage : config.sourceLanguage
    : null;

  const [view, setView] = useState<NotesView>(() => ((config?.notesLanguages.length ?? 1) > 1 ? 'both' : primary));
  const shown = useMemo<LanguageCode[]>(
    () => (view === 'both' ? (other ? [primary, other] : [primary]) : [view]),
    [view, primary, other],
  );

  // A language without a variant is created on demand (once). The server accepts it only after the primary is ready.
  const requested = useRef(new Set<LanguageCode>());
  const primaryReady = variantOf(state.notes, primary)?.status === 'ready';
  const { requestNotesLanguage } = meeting;
  useEffect(() => {
    if (failed || !primaryReady) return;
    for (const language of shown) {
      if (language === primary || variantOf(state.notes, language) || requested.current.has(language)) continue;
      requested.current.add(language);
      requestNotesLanguage(language);
    }
  }, [failed, primaryReady, shown, primary, state.notes, requestNotesLanguage]);

  const segmentTimes = useMemo(() => new Map(state.segments.map((segment) => [segment.id, segment.startMs])), [state.segments]);
  const narrow = useMediaQuery('(max-width: 47.99rem)');
  const [transcriptOpen, setTranscriptOpen] = useState(() => !narrow);
  const details = useRef<HTMLDetailsElement>(null);

  const jumpToSource = (segmentId: SegmentId) => {
    setTranscriptOpen(true);
    // The row exists even while the <details> is closed; wait one frame so it can be laid out.
    requestAnimationFrame(() => {
      const row = details.current?.querySelector<HTMLElement>(`[data-segment-id="${CSS.escape(segmentId)}"]`);
      if (!row) return;
      row.setAttribute('tabindex', '-1');
      row.scrollIntoView?.({ block: 'center' });
      row.focus({ preventScroll: true });
      row.classList.add('segment--target');
      setTimeout(() => row.classList.remove('segment--target'), 2400);
    });
  };

  const notesUrl = failed ? null : notesDownloadUrl(state.downloads, view);
  const languageName = (code: LanguageCode) => languageLabel(code, languages);
  const options: { value: NotesView; label: string }[] = [{ value: primary, label: languageName(primary) }];
  if (other) options.push({ value: other, label: languageName(other) });
  if (other) options.push({ value: 'both', label: copy.notes.both });

  const session = config
    ? { sourceLanguage: config.sourceLanguage, targetLanguage: config.targetLanguage, bidirectional: config.bidirectional }
    : null;

  return (
    <div className="ended">
      <div className="ended__head">
        <EndHeading ended={state.ended} failed={failed} headingRef={headingRef} />
        {banners}
      </div>
      <div className="ended__aside">
        <EndAside
          ended={state.ended}
          downloads={state.downloads}
          notesUrl={notesUrl}
          onNewSession={meeting.newSession}
          notesSwitch={
            !failed && other ? (
              <div className="end-aside__notes">
                <span className="end-aside__label">{copy.notes.language}</span>
                <Segmented label={copy.notes.language} value={view} options={options} onChange={setView} block />
              </div>
            ) : null
          }
        />
      </div>
      <div className="ended__main">
        {!failed && (
          <NotesPanel
            info={state.notes}
            finalNotes={state.finalNotes}
            liveNotes={state.liveNotes}
            languages={shown}
            primaryLanguage={primary}
            languageInfos={languages}
            segmentTimes={segmentTimes}
            onJumpToSource={jumpToSource}
            onRegenerate={meeting.regenerateNotes}
            onRetryLanguage={meeting.requestNotesLanguage}
            downloadUrl={notesUrl}
          />
        )}
        <details
          ref={details}
          className="transcript-details"
          open={transcriptOpen}
          onToggle={(event) => setTranscriptOpen(event.currentTarget.open)}
        >
          <summary>
            <span className="section-title">{copy.end.transcriptToggle}</span>
            <span className="transcript-details__count">{copy.end.segmentCountLabel(state.segments.length)}</span>
          </summary>
          <TranscriptView
            segments={state.segments}
            partial={state.partial}
            draft={state.draft}
            gaps={state.gaps}
            languages={languages}
            session={session}
            mode="finished"
          />
        </details>
      </div>
    </div>
  );
}
