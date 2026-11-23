import { useRef } from 'react';
import type { ErrorInfo, LanguageCode, LanguageInfo, MeetingNotes, NotesInfo, SegmentId } from '@p01/shared';
import { variantOf, type FinalNotesByLanguage } from '../state/notes';
import { copy } from './copy';
import { Icon } from './Icon';
import { describeNotesError, languageLabel } from './messages';
import { NotesDocument } from './NotesDocument';

export interface NotesPanelProps {
  info: NotesInfo | null;
  finalNotes: FinalNotesByLanguage;
  /** Latest live draft: shown while the final notes are pending and as a fallback when they failed. */
  liveNotes: MeetingNotes | null;
  /** Languages shown now: one, or two side by side. [0] of the session is the primary. */
  languages: readonly LanguageCode[];
  primaryLanguage: LanguageCode;
  languageInfos?: readonly LanguageInfo[];
  segmentTimes?: ReadonlyMap<SegmentId, number>;
  onJumpToSource?: (segmentId: SegmentId) => void;
  /** Regenerate the primary notes. */
  onRegenerate?: () => void;
  /** Retry (or create) a translated variant. */
  onRetryLanguage?: (language: LanguageCode) => void;
  /** Markdown download for the current view. */
  downloadUrl?: string | null;
}

function Skeleton({ label }: { label: string }) {
  return (
    <div className="skeleton-doc" aria-hidden="true">
      <span className="skeleton skeleton--title" />
      <span className="skeleton" /><span className="skeleton" /><span className="skeleton skeleton--short" />
      <span className="skeleton skeleton--heading" />
      <span className="skeleton" /><span className="skeleton skeleton--short" />
      <span className="skeleton skeleton--heading" />
      <span className="skeleton skeleton--row" /><span className="skeleton skeleton--row" />
      <span className="visually-hidden">{label}</span>
    </div>
  );
}

function Failure({ error, language, languageName, retry, retryLabel }: {
  retryLabel: string;
  error: ErrorInfo | null;
  language: LanguageCode;
  languageName: string;
  retry?: () => void;
}) {
  const message = describeNotesError(error, languageName);
  const empty = error?.code === 'TRANSCRIPT_EMPTY';
  return (
    <div className={`callout banner banner--${empty ? 'info' : 'warning'}`} data-language={language}>
      <Icon name={empty ? 'info' : 'warning'} />
      <div className="banner__text">
        <strong>{message.title}</strong>
        <span>{message.body}</span>
        {message.retryable && retry && (
          <div className="banner__actions">
            <button type="button" className="btn" onClick={retry}>{retryLabel}</button>
          </div>
        )}
      </div>
    </div>
  );
}

function Draft({ notes, ...rest }: { notes: MeetingNotes } & Pick<NotesPanelProps, 'segmentTimes' | 'onJumpToSource'>) {
  return (
    <div className="notes-draft">
      <p className="notes-draft__label"><span className="tag tag--draft">{copy.transcript.interim}</span>{copy.notes.draftTitle}</p>
      <NotesDocument notes={notes} {...rest} />
    </div>
  );
}

/** Final meeting notes after the meeting: draft -> final, per-language pending / failed / retry states. */
export function NotesPanel({
  info,
  finalNotes,
  liveNotes,
  languages,
  primaryLanguage,
  languageInfos,
  segmentTimes,
  onJumpToSource,
  onRegenerate,
  onRetryLanguage,
  downloadUrl,
}: NotesPanelProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  const primary = variantOf(info, primaryLanguage);
  const columns = languages.map((language) => ({
    language,
    variant: variantOf(info, language),
    notes: finalNotes[language] ?? null,
  }));
  const anyPending = columns.some(({ variant, notes }) => !notes && variant?.status === 'pending');
  const anyReady = columns.some(({ notes, variant }) => notes && variant?.status === 'ready');
  const primaryFailed = columns.some(({ language, variant }) => language === primaryLanguage && variant?.status === 'failed');
  const failedTitle = primary?.status === 'failed' ? `${describeNotesError(primary.error).title}.` : '';

  const retry = (language: LanguageCode) => {
    heading.current?.focus({ preventScroll: true });
    if (language === primaryLanguage) onRegenerate?.();
    else onRetryLanguage?.(language);
  };

  return (
    <>
      <p className="visually-hidden" role="status">
        {primary?.status === 'ready' && !anyPending
          ? copy.notes.ready
          : anyPending ? copy.notes.pendingAnnouncement : primaryFailed ? failedTitle : ''}
      </p>
      <section className="notes-sheet" aria-labelledby="notes-title" aria-busy={anyPending}>
        <header className="notes-sheet__header">
          <h2 id="notes-title" tabIndex={-1} ref={heading}>{copy.notes.title}</h2>
          <div className="notes-sheet__actions">
            {anyReady && onRegenerate && primary?.status === 'ready' && (
              <button type="button" className="btn" onClick={onRegenerate}>{copy.notes.regenerate}</button>
            )}
            {anyReady && downloadUrl && (
              <a className="btn" href={downloadUrl} download><Icon name="download" />{copy.notes.download}</a>
            )}
          </div>
        </header>

        <div className={`notes-columns${columns.length > 1 ? ' notes-columns--two' : ''}`}>
          {columns.map(({ language, variant, notes }) => {
            const name = languageLabel(language, languageInfos);
            const isPrimary = language === primaryLanguage;
            let body;
            if (notes && variant?.status === 'ready') {
              body = (
                <>
                  <NotesDocument notes={notes} segmentTimes={segmentTimes} onJumpToSource={onJumpToSource} />
                  {notes.model === 'mock' && <p className="hint">{copy.notes.mock}</p>}
                </>
              );
            } else if (variant?.status === 'failed') {
              body = (
                <>
                  <Failure error={variant.error} language={language} languageName={name} retry={() => retry(language)} retryLabel={isPrimary ? copy.notes.retry : copy.notes.retryLanguage} />
                  {isPrimary && liveNotes && (
                    <>
                      <p className="hint">{copy.notes.draftFallback}</p>
                      <Draft notes={liveNotes} segmentTimes={segmentTimes} onJumpToSource={onJumpToSource} />
                    </>
                  )}
                </>
              );
            } else if (variant === null || variant.status === 'not_started') {
              body = isPrimary ? (
                <div className="notes-idle">
                  <p className="hint">{copy.notes.notStarted}</p>
                  {onRegenerate && <button type="button" className="btn" onClick={onRegenerate}>{copy.notes.create}</button>}
                </div>
              ) : primary?.status === 'ready' || primary?.status === 'pending' ? (
                <Skeleton label={copy.notes.generatingLanguage(name)} />
              ) : (
                <p className="hint">{copy.notes.needsPrimary}</p>
              );
            } else if (isPrimary && liveNotes) {
              body = (
                <>
                  <p className="notes-pending"><span className="spinner" aria-hidden="true" />
                    <span><strong>{copy.notes.pending}</strong> {copy.notes.draftHint}</span>
                  </p>
                  <Draft notes={liveNotes} segmentTimes={segmentTimes} onJumpToSource={onJumpToSource} />
                </>
              );
            } else {
              body = (
                <>
                  <p className="notes-pending"><span className="spinner" aria-hidden="true" />
                    <span>
                      <strong>{isPrimary ? copy.notes.pending : copy.notes.generatingLanguage(name)}</strong>
                      {isPrimary && <> {copy.notes.pendingHint}</>}
                    </span>
                  </p>
                  <Skeleton label={copy.notes.pending} />
                </>
              );
            }
            return (
              <div key={language} className="notes-column" lang={language}>
                {columns.length > 1 && (
                  <p className="notes-column__label"><span className="lang-tag"><span aria-hidden="true">{language.toUpperCase()}</span><span className="visually-hidden">{name}</span></span></p>
                )}
                {body}
              </div>
            );
          })}
        </div>
      </section>
    </>
  );
}
