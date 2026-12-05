import { useId, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { MAX_SESSION_TITLE_LENGTH, type SessionListItem } from '@p01/shared';
import { Button } from '../components/Button';
import { Icon } from '../components/Icon';
import { StatusChip } from '../components/StatusChip';
import { TextField } from '../components/TextField';
import { copy, languageNames } from '../copy/copy';
import { meetingPath } from '../meeting/use-session-route';
import { statusOf } from './errors';
import { formatDuration, formatStarted } from './format';
import type { MeetingsApi } from './meetings-api';
import { checkTitle } from './title';

export interface MeetingRowProps {
  meeting: SessionListItem;
  api: MeetingsApi;
  onRenamed(id: string, title: string | null, customTitle: boolean): void;
  onDelete(meeting: SessionListItem): void;
  /** Short confirmation for screen readers and the toast area. */
  onNotice(message: string): void;
}

const NOTES_TONE = { ready: 'live', pending: 'neutral', failed: 'warning', not_started: 'neutral' } as const;

export function MeetingRow({ meeting, api, onRenamed, onDelete, onNotice }: MeetingRowProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [saving, setSaving] = useState(false);
  const renameButton = useRef<HTMLButtonElement>(null);
  const formId = useId();
  const title = meeting.title ?? copy.meetings.untitled;
  const live = meeting.state === 'active' || meeting.state === 'detached' || meeting.state === 'ending';

  const startEdit = () => {
    setDraft(meeting.title ?? '');
    setError(undefined);
    setEditing(true);
  };
  const stopEdit = () => {
    setEditing(false);
    // Put focus back where the user was once the field is gone.
    requestAnimationFrame(() => renameButton.current?.focus());
  };

  const save = async (next: string | null) => {
    if (saving) return;
    setSaving(true);
    try {
      const result = await api.rename(meeting.sessionId, next);
      onRenamed(meeting.sessionId, result.title, result.customTitle);
      onNotice(next === null ? copy.meetings.renamedReset : copy.meetings.renamed);
      setSaving(false);
      stopEdit();
    } catch (e) {
      const status = statusOf(e);
      setError(status === 400 ? copy.meetings.renameBadChars : status === 0 ? copy.meetings.networkError : copy.meetings.renameFailed);
      setSaving(false);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const check = checkTitle(draft);
    if (!check.ok) {
      setError(
        check.reason === 'empty'
          ? copy.meetings.renameEmpty
          : check.reason === 'too-long'
            ? copy.meetings.renameTooLong(MAX_SESSION_TITLE_LENGTH)
            : copy.meetings.renameBadChars,
      );
      return;
    }
    // Nothing changed: do not turn an automatic title into a custom one.
    if (check.value === meeting.title) {
      stopEdit();
      return;
    }
    void save(check.value);
  };

  const languages = (
    <span className="meetings-row__langs">
      {languageNames[meeting.sourceLanguage]}
      <Icon name={meeting.bidirectional ? 'arrow-left-right' : 'arrow-right'} size={14} />
      <span className="visually-hidden">{meeting.bidirectional ? 'and' : 'to'}</span>
      {languageNames[meeting.targetLanguage]}
    </span>
  );

  return (
    <li className="meetings-row" data-live={live ? 'true' : undefined}>
      <div className="meetings-row__main">
        {editing ? (
          <form className="meetings-rename" onSubmit={submit} noValidate id={formId}>
            <TextField
              label={copy.meetings.renameLabel}
              type="text"
              autoComplete="off"
              value={draft}
              error={error}
              hint={copy.meetings.renameHint(MAX_SESSION_TITLE_LENGTH)}
              onChange={(e) => {
                setDraft(e.target.value);
                setError(undefined);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation();
                  stopEdit();
                }
              }}
              autoFocus
            />
            <div className="meetings-rename__actions">
              <Button variant="primary" type="submit" loading={saving}>
                {saving ? copy.meetings.renameSaving : copy.meetings.renameSave}
              </Button>
              <Button variant="ghost" onClick={stopEdit} disabled={saving}>
                {copy.meetings.renameCancel}
              </Button>
              {meeting.customTitle ? (
                <Button variant="ghost" onClick={() => void save(null)} disabled={saving}>
                  {copy.meetings.renameReset}
                </Button>
              ) : null}
            </div>
          </form>
        ) : (
          <h2 className="meetings-row__title">
            <Link to={meetingPath(meeting.sessionId)} className="meetings-row__link">
              {title}
              <Icon name="arrow-right" size={16} className="meetings-row__cue" />
            </Link>
          </h2>
        )}
        <p className="meetings-row__meta">
          <time dateTime={meeting.startedAt}>{formatStarted(meeting.startedAt)}</time>
          <span>{formatDuration(meeting.durationMs)}</span>
          {languages}
        </p>
        <div className="meetings-row__chips">
          {live ? <StatusChip tone="live">{copy.meetings.live}</StatusChip> : null}
          {meeting.state === 'failed' ? <StatusChip tone="error">{copy.meetings.failed}</StatusChip> : null}
          {/* "Ready" is the normal case: plain text. Chips are kept for states that need attention. */}
          {!live && meeting.notesStatus === 'ready' ? (
            <span className="meetings-row__notes-ready">
              <Icon name="circle-check" size={16} />
              {copy.meetings.notes.ready}
            </span>
          ) : null}
          {!live && meeting.notesStatus !== 'ready' ? (
            <StatusChip tone={NOTES_TONE[meeting.notesStatus]}>{copy.meetings.notes[meeting.notesStatus]}</StatusChip>
          ) : null}
        </div>
        {meeting.speakerNames.length > 0 ? <p className="meetings-row__speakers">{copy.meetings.speakers(meeting.speakerNames.join(', '))}</p> : null}
      </div>
      {editing ? null : (
        <div className="meetings-row__tools">
          <button ref={renameButton} type="button" className="meetings-icon-button" aria-label={copy.meetings.renameFor(title)} onClick={startEdit}>
            <Icon name="pencil" size={18} />
          </button>
          <button type="button" className="meetings-icon-button" aria-label={copy.meetings.deleteFor(title)} onClick={() => onDelete(meeting)}>
            <Icon name="trash" size={18} />
          </button>
        </div>
      )}
    </li>
  );
}
