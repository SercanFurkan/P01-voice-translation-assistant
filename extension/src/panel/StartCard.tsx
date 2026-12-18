import type { ConsentNoticeResponse } from '@p01/shared';
import { BACKEND_URL } from '../config';
import { MIC_OFF_TEXT, SERVER_DOWN_TEXT, type AuthStatus, type ClickOutcome, type MicState } from '../messages';

export interface StartCardProps {
  outcome: ClickOutcome | null;
  micPerm: MicState | 'unknown';
  notice: ConsentNoticeResponse | null;
  informed: boolean;
  copied: boolean;
  busy: boolean;
  /** The fallback popup window for the microphone is open. */
  popupOpen: boolean;
  auth: AuthStatus | null;
  onInformed(v: boolean): void;
  onCopy(): void;
  onConfirmConsent(): void;
  onGrantMic(): void;
  onTabOnly(): void;
  onRetry(): void;
  onPair(): void;
}

/** The ONE action a first-run state needs; null when the manual "Başlat" button is enough. */
export function pendingAction(outcome: ClickOutcome | null): 'login' | 'consent' | 'mic' | 'server' | null {
  switch (outcome?.kind) {
    case 'login_needed': return 'login';
    case 'consent_needed': return 'consent';
    case 'mic_needed': return 'mic';
    case 'server_down': return 'server';
    default: return null;
  }
}

export function StartCard(p: StartCardProps) {
  const action = pendingAction(p.outcome);
  if (action === 'login') {
    return (
      <section className="card action" data-action="login">
        <h2>Giriş yapın</h2>
        <p>Minuvo'ya giriş yapın. Giriş sayfası açıldı; giriş yapınca toplantı kendiliğinden başlar.</p>
        <a className="btn" href={`${BACKEND_URL}/login?next=/app`} target="_blank" rel="noreferrer">Giriş sayfasını aç</a>
        {p.auth?.pairing ? (
          <p>
            Kod: <code className="code">{p.auth.pairing.code}</code>{' '}
            <a href={p.auth.pairing.link} target="_blank" rel="noreferrer">Eşleştirme sayfasını aç</a>
          </p>
        ) : (
          <p className="fine"><a href="#pair" onClick={(e) => { e.preventDefault(); p.onPair(); }}>Başka bir tarayıcıdan mı? Kodla eşleştir</a></p>
        )}
      </section>
    );
  }
  if (action === 'server') {
    return (
      <section className="card action" data-action="server">
        <h2>Sunucuya ulaşılamıyor</h2>
        <p className="error" role="alert">{SERVER_DOWN_TEXT}</p>
        <button className="btn primary" disabled={p.busy} onClick={p.onRetry}>Tekrar dene</button>
      </section>
    );
  }
  if (action === 'consent') {
    return (
      <section className="card action" data-action="consent">
        <fieldset className="consent">
          <legend>Katılımcıları bilgilendirin</legend>
          <p className="notice-text">{p.notice?.text ?? 'Bildirim metni yükleniyor…'}</p>
          <button className="btn small" disabled={!p.notice} onClick={p.onCopy}>{p.copied ? 'Panoya kopyalandı' : 'Bildirimi panoya kopyala'}</button>
          <small className="fine">Toplantı sohbetine kendiniz yapıştırın.</small>
          <label className="check">
            <input type="checkbox" checked={p.informed} onChange={(e) => p.onInformed(e.target.checked)} /> Anladım, katılımcıları bilgilendireceğim — her toplantıda otomatik başlat
          </label>
        </fieldset>
        <button className="btn primary" disabled={!p.informed || !p.notice || p.busy} onClick={p.onConfirmConsent}>Onayla ve başlat</button>
      </section>
    );
  }
  if (action === 'mic') {
    return (
      <section className="card action" data-action="mic">
        <h2>Mikrofon izni</h2>
        <p>Sesinizi de çevirebilmek için mikrofon izni gerekiyor.</p>
        <button className="btn primary" disabled={p.busy} onClick={p.onGrantMic}>Mikrofon izni ver ve başlat</button>
        <button className="btn" disabled={p.busy} onClick={p.onTabOnly}>Yalnızca toplantı sesiyle başlat</button>
        {p.popupOpen && <small className="fine">İzin penceresi açıldı; orada izin verince toplantı başlar.</small>}
      </section>
    );
  }
  return null;
}

/** "Mikrofon kapalı" line with the way back, shown whenever the mic is wanted but off. */
export function MicOffNote() {
  return (
    <p className="warning" data-testid="mic-off">
      {MIC_OFF_TEXT}.{' '}
      <small className="fine">
        Yeniden açmak için: chrome://extensions → Minuvo → Ayrıntılar → Site ayarları → Mikrofon: İzin ver. Sonra simgeye tekrar tıklayın.
      </small>
    </p>
  );
}
