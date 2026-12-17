import type { ErrorInfo, LanguageCode, LanguageInfo, MeetingNotes, NotesVariantState, SegmentId, TranscriptSegment } from '@p01/shared';
import { Button } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { copy } from '../../copy/copy';
import { describeNotesError, languageLabel } from '../../copy/messages';
import { NotesDocument } from './NotesDocument';
import './ended.css';

export interface NotesColumnProps {
  language: LanguageCode;
  isPrimary: boolean;
  variant: NotesVariantState | null;
  /** Ready final notes in this language, if any. */
  notes: MeetingNotes | null;
  /** The primary variant, to know if a translation can start. */
  primary: NotesVariantState | null;
  /** Live draft of the meeting: shown while the final notes are pending and when they failed. */
  liveNotes: MeetingNotes | null;
  languages?: readonly LanguageInfo[];
  /** Transcript, for speaker chips on note items. */
  segments?: readonly TranscriptSegment[];
  /** The post-meeting speaker pass is running: shown instead of the plain "writing notes" status. */
  speakerPass?: boolean;
  onJumpToSegment?(id: SegmentId): void;
  onRegenerate(): void;
  onRetryLanguage(language: LanguageCode): void;
}

function Skeleton() {
  return (
    <div className="skel" data-skeleton aria-hidden="true">
      <span className="skel__line skel__line--title" />
      <span className="skel__line" />
      <span className="skel__line" />
      <span className="skel__line skel__line--short" />
      <span className="skel__line skel__line--heading" />
      <span className="skel__line" />
      <span className="skel__line skel__line--short" />
      <span className="skel__line skel__line--heading" />
      <span className="skel__line skel__line--row" />
      <span className="skel__line skel__line--row" />
    </div>
  );
}

function Failure({
  error,
  languageName,
  retryLabel,
  onRetry,
}: {
  error: ErrorInfo | null;
  languageName: string;
  retryLabel: string;
  onRetry(): void;
}) {
  const message = describeNotesError(error, languageName);
  const empty = error?.code === 'TRANSCRIPT_EMPTY';
  return (
    <div className="nfail" data-tone={empty ? 'info' : 'warning'} role="status">
      <Icon name={empty ? 'info' : 'triangle-alert'} size={20} />
      <div className="nfail__text">
        <strong>{message.title}</strong>
        <span>{message.body}</span>
        {message.retryable ? (
          <Button variant="secondary" onClick={onRetry}>
            <Icon name="refresh-cw" size={16} />
            {retryLabel}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function Draft({ notes, segments, onJumpToSegment }: Pick<NotesColumnProps, 'segments' | 'onJumpToSegment'> & { notes: MeetingNotes }) {
  return (
    <div className="ndraft">
      <p className="ndraft__label">
        <span className="ndraft__tag">{copy.transcript.interim}</span>
        {copy.notes.draftTitle}
      </p>
      <NotesDocument notes={notes} segments={segments} onJumpToSegment={onJumpToSegment} />
    </div>
  );
}

/** One language of the final notes in its current state: ready, pending, failed or not started. */
export function NotesColumn({
  language,
  isPrimary,
  variant,
  notes,
  primary,
  liveNotes,
  languages,
  segments,
  speakerPass = false,
  onJumpToSegment,
  onRegenerate,
  onRetryLanguage,
}: NotesColumnProps) {
  const name = languageLabel(language, languages);

  if (notes && variant?.status === 'ready') {
    return (
      <>
        <NotesDocument notes={notes} segments={segments} onJumpToSegment={onJumpToSegment} />
        {notes.model === 'mock' ? <p className="nhint">{copy.notes.mock}</p> : null}
      </>
    );
  }

  if (variant?.status === 'failed') {
    return (
      <>
        <Failure
          error={variant.error}
          languageName={name}
          retryLabel={isPrimary ? copy.notes.retry : copy.notes.retryLanguage}
          onRetry={() => (isPrimary ? onRegenerate() : onRetryLanguage(language))}
        />
        {isPrimary && liveNotes ? (
          <>
            <p className="nhint">{copy.notes.draftFallback}</p>
            <Draft notes={liveNotes} segments={segments} onJumpToSegment={onJumpToSegment} />
          </>
        ) : null}
      </>
    );
  }

  // While the speaker pass runs the primary notes have not started yet, but they are about to.
  if ((variant === null || variant.status === 'not_started') && !(speakerPass && isPrimary)) {
    if (isPrimary) {
      return (
        <div className="nidle">
          <p className="nhint">{copy.notes.notStarted}</p>
          <Button variant="secondary" onClick={onRegenerate}>
            {copy.notes.create}
          </Button>
        </div>
      );
    }
    return primary?.status === 'ready' || primary?.status === 'pending' ? (
      <>
        <p className="npending">
          <Icon name="loader-circle" size={18} className="mn-spinner" />
          <strong>{copy.notes.generatingLanguage(name)}</strong>
        </p>
        <Skeleton />
      </>
    ) : (
      <p className="nhint">{copy.notes.needsPrimary}</p>
    );
  }

  // pending
  if (isPrimary && liveNotes) {
    return (
      <>
        <p className="npending">
          <Icon name="loader-circle" size={18} className="mn-spinner" />
          <span>
            <strong>{speakerPass ? copy.notes.speakerPass : copy.notes.pending}</strong>{' '}
            {speakerPass ? copy.notes.speakerPassHint : copy.notes.draftHint}
          </span>
        </p>
        <Draft notes={liveNotes} segments={segments} onJumpToSegment={onJumpToSegment} />
      </>
    );
  }
  return (
    <>
      <p className="npending">
        <Icon name="loader-circle" size={18} className="mn-spinner" />
        <span>
          <strong>{isPrimary ? (speakerPass ? copy.notes.speakerPass : copy.notes.pending) : copy.notes.generatingLanguage(name)}</strong>
          {isPrimary ? <> {speakerPass ? copy.notes.speakerPassHint : copy.notes.pendingHint}</> : null}
        </span>
      </p>
      <Skeleton />
    </>
  );
}
