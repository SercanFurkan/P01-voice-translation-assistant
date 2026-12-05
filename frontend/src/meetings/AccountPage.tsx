import { useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { useAuth } from '../auth/auth-context';
import { Button } from '../components/Button';
import { Dialog } from '../components/Dialog';
import { GlassPanel } from '../components/GlassPanel';
import { Icon } from '../components/Icon';
import { TextField } from '../components/TextField';
import { Toast } from '../components/Toast';
import { copy } from '../copy/copy';
import { useMeetingServices } from '../meeting/meeting-context';
import { statusOf } from './errors';
import { MeetingsApiError } from './meetings-api';
import './meetings.css';

/** Saves a blob through a temporary link; no data leaves the browser. */
function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Some browsers start the download after the click handler returns: keep the URL alive for a while.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

type ExportState = { kind: 'idle' } | { kind: 'busy' } | { kind: 'done' } | { kind: 'error'; message: string };

/** /app/account: export everything, or delete the account (password re-check plus explicit confirmation). */
export default function AccountPage() {
  const { meetings: api } = useMeetingServices();
  const { user, mode, logout, clearSession } = useAuth();
  const navigate = useNavigate();
  const [exportState, setExportState] = useState<ExportState>({ kind: 'idle' });
  const [dialogOpen, setDialogOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  const [fieldError, setFieldError] = useState<string | undefined>();
  const [formError, setFormError] = useState<string | null>(null);

  const passwordInput = useRef<HTMLInputElement>(null);

  const runExport = async () => {
    if (exportState.kind === 'busy') return;
    setExportState({ kind: 'busy' });
    try {
      const file = await api.exportAccount();
      saveBlob(file.blob, file.filename);
      setExportState({ kind: 'done' });
    } catch (e) {
      const status = statusOf(e);
      const wait = e instanceof MeetingsApiError ? e.retryAfterSec : undefined;
      setExportState({
        kind: 'error',
        message:
          status === 429 ? copy.account.exportBusy(wait) : status === 503 ? copy.account.unavailable : status === 0 ? copy.account.network : copy.account.exportFailed,
      });
    }
  };

  const closeDialog = () => {
    if (busy) return;
    setDialogOpen(false);
    setPassword('');
    setUnderstood(false);
    setFieldError(undefined);
    setFormError(null);
  };

  const confirmDelete = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (password.length === 0) {
      setFieldError(copy.account.passwordRequired);
      passwordInput.current?.focus();
      return;
    }
    if (!understood) return;
    setBusy(true);
    setFieldError(undefined);
    setFormError(null);
    try {
      await api.deleteAccount(password);
    } catch (e) {
      setBusy(false);
      const status = statusOf(e);
      const wait = e instanceof MeetingsApiError ? e.retryAfterSec : undefined;
      if (status === 403) {
        setFieldError(copy.account.wrongPassword);
        passwordInput.current?.focus();
      }
      else if (status === 409) setFormError(copy.account.liveMeeting);
      else if (status === 429) setFormError(copy.account.rateLimited(wait));
      else if (status === 503) setFormError(copy.account.unavailable);
      else if (status === 0) setFormError(copy.account.network);
      else setFormError(copy.account.failed);
      return;
    }
    // The server cleared the cookie: leave /app first so nothing re-requests with a dead session.
    navigate('/', { replace: true });
    // Demo accounts live in this browser's storage: end that session too, or a reload would sign the user back in.
    if (mode === 'mock') void logout().catch(() => clearSession());
    else clearSession();
  };

  return (
    <div className="meetings meetings--narrow">
      <header className="meetings__head">
        <div>
          <h1 className="meetings__title">{copy.account.title}</h1>
          <p className="meetings__lead">{copy.account.lead}</p>
        </div>
      </header>

      {user ? (
        <p className="account-who">
          <Icon name="user" size={18} />
          <span>
            {user.name}
            <span className="account-who__email"> · {user.email}</span>
          </span>
        </p>
      ) : null}

      <GlassPanel as="section" strength="strong" className="account-card" aria-labelledby="account-export-title">
        <h2 id="account-export-title" className="account-card__title">
          {copy.account.exportTitle}
        </h2>
        <p className="account-card__body">{copy.account.exportBody}</p>
        <div className="account-card__actions">
          <Button variant="secondary" loading={exportState.kind === 'busy'} onClick={() => void runExport()}>
            <Icon name="download" size={18} />
            {exportState.kind === 'busy' ? copy.account.exporting : copy.account.exportButton}
          </Button>
        </div>
        {exportState.kind === 'done' ? <Toast tone="success">{copy.account.exported}</Toast> : null}
        {exportState.kind === 'error' ? <Toast tone="error">{exportState.message}</Toast> : null}
      </GlassPanel>

      <GlassPanel as="section" strength="strong" className="account-card account-card--danger" aria-labelledby="account-delete-title">
        <h2 id="account-delete-title" className="account-card__title">
          {copy.account.deleteTitle}
        </h2>
        <p className="account-card__body">{copy.account.deleteBody}</p>
        <div className="account-card__actions">
          <Button variant="primary" className="meetings-danger" onClick={() => setDialogOpen(true)}>
            <Icon name="trash" size={18} />
            {copy.account.deleteButton}
          </Button>
        </div>
      </GlassPanel>

      <Dialog open={dialogOpen} role="alertdialog" title={copy.account.dialogTitle} onCancel={closeDialog}>
        <form className="account-form" onSubmit={(e) => void confirmDelete(e)} noValidate>
          <p className="meetings-dialog__text">{copy.account.dialogBody}</p>
          <TextField
            label={copy.account.password}
            type="password"
            autoComplete="current-password"
            value={password}
            hint={copy.account.passwordHint}
            error={fieldError}
            onChange={(e) => {
              setPassword(e.target.value);
              setFieldError(undefined);
            }}
            ref={passwordInput}
            data-autofocus=""
          />
          <label className="account-form__check">
            <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
            <span>{copy.account.understand}</span>
          </label>
          {formError ? (
            <p className="meetings-dialog__error" role="alert">
              {formError}
            </p>
          ) : null}
          <div className="meetings-dialog__actions">
            <Button variant="secondary" onClick={closeDialog} disabled={busy}>
              {copy.account.cancel}
            </Button>
            <Button variant="primary" type="submit" className="meetings-danger" loading={busy} disabled={!understood && !busy}>
              {busy ? copy.account.confirming : copy.account.confirm}
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
