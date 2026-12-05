import { useState } from 'react';
import type { SessionListItem } from '@p01/shared';
import { Button } from '../components/Button';
import { Dialog } from '../components/Dialog';
import { copy } from '../copy/copy';
import { statusOf } from './errors';
import type { MeetingsApi } from './meetings-api';

export interface DeleteMeetingDialogProps {
  meeting: SessionListItem;
  api: MeetingsApi;
  onClose(): void;
  /** Called once the server confirmed the deletion (or says the meeting is already gone). */
  onDeleted(): void;
}

/** Confirmation before a permanent delete. A live meeting (409) keeps the dialog open with the reason. */
export function DeleteMeetingDialog({ meeting, api, onClose, onDeleted }: DeleteMeetingDialogProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const title = meeting.title ?? copy.meetings.untitled;

  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.remove(meeting.sessionId);
      onDeleted();
    } catch (e) {
      const status = statusOf(e);
      if (status === 404) onDeleted();
      else {
        setError(status === 409 ? copy.meetings.deleteLive : status === 0 ? copy.meetings.networkError : copy.meetings.deleteFailed);
        setBusy(false);
      }
    }
  };

  return (
    <Dialog open role="alertdialog" title={copy.meetings.deleteTitle} onCancel={() => (busy ? undefined : onClose())}>
      <p className="meetings-dialog__text">{copy.meetings.deleteBody(title)}</p>
      {error ? (
        <p className="meetings-dialog__error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="meetings-dialog__actions">
        <Button variant="secondary" onClick={onClose} disabled={busy} data-autofocus="">
          {copy.meetings.deleteCancel}
        </Button>
        <Button variant="primary" className="meetings-danger" loading={busy} onClick={confirm}>
          {busy ? copy.meetings.deleting : copy.meetings.deleteConfirm}
        </Button>
      </div>
    </Dialog>
  );
}
