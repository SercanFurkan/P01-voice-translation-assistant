import { useCallback, useMemo, useEffect, useReducer, useRef, useState } from 'react';
import { LANGUAGES, type ConfigResponse, type ConsentNoticeResponse, type LanguageCode } from '@p01/shared';
import { BACKEND_URL, platformSpeakersEnabled } from '../config';
import { meetingPlatform } from '../meeting-tabs';
import { MeetIndicator } from './MeetIndicator';
import {
  MIC_FLAG_KEY,
  PANEL_PORT,
  PERMISSIONS_PATH,
  type AuthStatus,
  type ClickOutcome,
  type MicHint,
  type PanelPortMessage,
  type PanelRequest,
} from '../messages';
import { browserMicDeps, requestMicrophone } from '../permissions/mic';
import { DEFAULT_SETTINGS, loadSettings, saveSettings, type Settings } from '../settings';
import { NotesView } from './NotesView';
import { MicOffNote, StartCard, pendingAction } from './StartCard';
import { buildSpeakerViews } from './speakers';
import { Logo } from './Logo';
import { Subtitles } from './Subtitles';
import { closeSidePanel } from './close-panel';
import { useMicPermission } from './useMicPermission';
import { initialPanelState, notesPending, reducePanel, type PanelState } from './reducer';

type Action = { type: 'replay'; state: PanelState } | { type: 'event'; event: Parameters<typeof reducePanel>[1] };

function reducer(state: PanelState, action: Action): PanelState {
  return action.type === 'replay' ? action.state : reducePanel(state, action.event);
}

const LARGE_KEY = 'minuvo.panel.large';
function readLarge(): boolean {
  try { return localStorage.getItem(LARGE_KEY) === '1'; } catch { return false; }
}
function writeLarge(v: boolean): void {
  try { localStorage.setItem(LARGE_KEY, v ? '1' : '0'); } catch { /* storage unavailable: keep the choice for this session only */ }
}

const languageName = (code: string) => LANGUAGES.find((l) => l.code === code)?.nativeName ?? code;

export function App() {
  const [state, dispatch] = useReducer(reducer, initialPanelState);
  const [tabId, setTabId] = useState<number | null>(null);
  const [tabUrl, setTabUrl] = useState<string | undefined>(undefined);
  const [serverAccepts, setServerAccepts] = useState<boolean | null>(null);
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [outcome, setOutcome] = useState<ClickOutcome | null>(null);
  const langs = { source: settings.sourceLanguage, target: settings.targetLanguage };
  const mic = settings.mic;
  const change = (patch: Partial<Settings>) => {
    setSettings((s) => ({ ...s, ...patch }));
    void saveSettings(chrome.storage.local, patch);
  };
  const [startError, setStartError] = useState<string | null>(null);
  const [notice, setNotice] = useState<ConsentNoticeResponse | null>(null);
  const [informed, setInformed] = useState(false);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [popupOpen, setPopupOpen] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);
  const micPerm = useMicPermission();
  const portRef = useRef<chrome.runtime.Port | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [largeText, setLargeText] = useState(readLarge);
  const toggleLarge = () => setLargeText((v) => { writeLarge(!v); return !v; });

  // Rebuild state from the offscreen document's cache; reconnect if it was not there yet.
  const connect = useCallback(() => {
    const port = chrome.runtime.connect({ name: PANEL_PORT });
    portRef.current = port;
    port.onMessage.addListener((raw) => {
      const m = raw as PanelPortMessage;
      if (m.type === 'replay') dispatch({ type: 'replay', state: m.events.reduce(reducePanel, initialPanelState) });
      else dispatch({ type: 'event', event: m.event });
    });
    port.onDisconnect.addListener(() => {
      portRef.current = null;
      setTimeout(connect, 1000);
    });
  }, []);

  useEffect(() => {
    connect();
    void chrome.tabs.query({ active: true, currentWindow: true }).then(([t]) => {
      setTabId(t?.id ?? null);
      setTabUrl(t?.url);
    });
    void chrome.runtime.sendMessage({ type: 'auth.status' }).then((s) => setAuth(s as AuthStatus));
    void loadSettings(chrome.storage.local).then(setSettings);
    void fetch(`${BACKEND_URL}/api/consent/notice?lang=tr`)
      .then((r) => r.json() as Promise<ConsentNoticeResponse>)
      .then(setNotice)
      .catch(() => undefined);
    void fetch(`${BACKEND_URL}/api/config`)
      .then((r) => r.json() as Promise<ConfigResponse>)
      .then((c) => {
        // Server defaults only matter on a fresh install; remembered choices win.
        void chrome.storage.local.get('settings').then((got) => {
          if (got['settings'] === undefined) setSettings((s) => ({ ...s, sourceLanguage: c.defaults.sourceLanguage, targetLanguage: c.defaults.targetLanguage }));
        });
        setServerAccepts(platformSpeakersEnabled(c));
      })
      .catch(() => undefined);
    return () => portRef.current?.disconnect();
  }, [connect]);

  // What the toolbar click / Alt+M did (the panel opens after it), and the login wait.
  useEffect(() => {
    const poll = () => {
      void chrome.runtime.sendMessage({ type: 'start.outcome' }).then((o) => setOutcome((o as ClickOutcome | null) ?? null));
      void chrome.runtime.sendMessage({ type: 'auth.status' }).then((s) => setAuth(s as AuthStatus));
    };
    poll();
    const timer = setInterval(poll, 2000);
    return () => clearInterval(timer);
  }, []);

  // Logged in after the 2 minute wait of the service worker ran out: continue the pending start here.
  const loginKickRef = useRef(false);
  useEffect(() => {
    if (outcome?.kind === 'login_needed' && auth?.hasToken && !loginKickRef.current) {
      loginKickRef.current = true;
      void continueStart();
    }
    if (outcome?.kind !== 'login_needed') loginKickRef.current = false;
  });

  const platformOfTab = meetingPlatform(tabUrl);
  const speakerViews = useMemo(() => buildSpeakerViews(state.speakers), [state.speakers]);
  const running = state.phase === 'starting' || state.phase === 'live' || state.phase === 'reconnecting' || state.phase === 'ending';

  const remembered = notice !== null && settings.consentVersion === notice.version;

  /** Every start goes through the service worker's state machine (login, server, consent, mic) for this tab. */
  const continueStart = async (mic?: MicHint) => {
    if (tabId === null) return;
    setStartError(null);
    setBusy(true);
    try {
      const req: PanelRequest = { type: 'start.continue', tabId, ...(mic ? { mic } : {}) };
      const res = (await chrome.runtime.sendMessage(req)) as ClickOutcome | null;
      setOutcome(res);
      if (res?.kind === 'error') setStartError(res.message);
    } finally {
      setBusy(false);
    }
  };

  const confirmConsent = async () => {
    if (!notice || !informed) return;
    await saveSettings(chrome.storage.local, { consentVersion: notice.version });
    setSettings((s) => ({ ...s, consentVersion: notice.version }));
    await continueStart();
  };

  /** Microphone prompt inside the panel; right after the answer the pending start continues (no second click). */
  const grantMic = async () => {
    setBusy(true);
    const res = await requestMicrophone(browserMicDeps());
    if (res === 'blocked') {
      // The panel could not show the prompt: a small popup window asks and continues the start itself.
      setPopupOpen(true);
      setBusy(false);
      await chrome.windows.create({ url: chrome.runtime.getURL(PERMISSIONS_PATH), type: 'popup', width: 420, height: 320 }).catch(() => setPopupOpen(false));
      return;
    }
    await chrome.storage.local.set({ [MIC_FLAG_KEY]: res === 'granted' });
    setBusy(false);
    await continueStart(res === 'granted' ? 'granted' : 'denied');
  };

  const pair = async () => {
    const res = (await chrome.runtime.sendMessage({ type: 'pair.start' })) as { ok: boolean; pairing?: AuthStatus['pairing'] };
    if (res.ok) setAuth({ hasToken: false, pairing: res.pairing ?? null });
    const timer = setInterval(() => {
      void chrome.runtime.sendMessage({ type: 'auth.status' }).then((s) => {
        const st = s as AuthStatus;
        setAuth(st);
        if (st.hasToken || !st.pairing) clearInterval(timer);
      });
    }, 2000);
  };

  const closePanel = () => {
    if (tabId === null) return void window.close();
    void closeSidePanel(tabId, {
      ...(chrome.sidePanel.close ? { sidePanelClose: (o: { tabId: number }) => chrome.sidePanel.close!(o) } : {}),
      windowClose: () => window.close(),
      stillOpen: () => new Promise<boolean>((r) => setTimeout(() => r(true), 250)),
      disableForTab: async (id) => void (await chrome.runtime.sendMessage({ type: 'panel.disable', tabId: id } satisfies PanelRequest)),
    });
  };

  const absolute = (path: string) => `${BACKEND_URL}${path}`;

  return (
    <main className={['panel', state.sessionState === 'ended' ? 'is-ended' : '', running ? 'is-running' : '', largeText ? 'is-large' : ''].filter(Boolean).join(' ')}>
      <header className="top">
        <Logo />
        <div className="pills">
          <span className={`pill pill-${state.phase}`}><span className="pill-dot" aria-hidden="true" />{phaseLabel(state.phase)}</span>
          {state.status && <span className="pill">STT: {state.status.stt}</span>}
          {state.lastPipelineMs !== null && <span className="pill" title="Konuşmadan çeviriye geçen süre">{(state.lastPipelineMs / 1000).toFixed(1)} sn</span>}
        </div>
        <button className="close-x" aria-label="Paneli kapat" title="Paneli kapat" onClick={closePanel}>
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" focusable="false"><path d="M2 2l10 10M12 2L2 12" /></svg>
        </button>
      </header>

      {platformOfTab !== null && state.sessionState !== 'ended' && <MeetIndicator tabId={tabId} serverAccepts={serverAccepts} platform={platformOfTab} />}

      {!running && platformOfTab === null && (
        <p className="hint">Bir Google Meet, Teams veya Zoom toplantısı açın; sonra o sekmede Minuvo simgesine (veya Alt+M) tıklayın.</p>
      )}

      {!running && outcome?.kind === 'error' && !startError && <p className="error" role="alert">{outcome.message}</p>}
      {(startError || state.error) && <p className="error" role="alert">{startError ?? state.error?.message}</p>}
      {state.phase === 'failed' && !running && tabId !== null && (
        <button className="btn primary wide" onClick={() => void continueStart()} disabled={busy}>Tekrar dene</button>
      )}
      {state.warnings.map((w) => <p key={w} className="warning">{w}</p>)}

      {!running && state.sessionState !== 'ended' && (
        <StartCard
          outcome={outcome}
          micPerm={micPerm}
          notice={notice}
          informed={informed}
          copied={copied}
          busy={busy}
          popupOpen={popupOpen}
          auth={auth}
          onInformed={setInformed}
          onCopy={() => notice && void navigator.clipboard.writeText(notice.text).then(() => setCopied(true))}
          onConfirmConsent={() => void confirmConsent()}
          onGrantMic={() => void grantMic()}
          onTabOnly={() => void continueStart('off')}
          onRetry={() => void continueStart()}
          onPair={() => void pair()}
        />
      )}

      {!running && state.sessionState !== 'ended' && (
        <section className="card settings">
          <h2>Çeviri ayarları</h2>
          <div className="langs">
            <label className="field">
              <span>Konuşulan dil</span>
              <select value={langs.source} onChange={(e) => change({ sourceLanguage: e.target.value as LanguageCode })}>
                {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.nativeName}</option>)}
              </select>
            </label>
            <span className="swap" aria-hidden="true">⇄</span>
            <label className="field">
              <span>Çeviri dili</span>
              <select value={langs.target} onChange={(e) => change({ targetLanguage: e.target.value as LanguageCode })}>
                {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.nativeName}</option>)}
              </select>
            </label>
          </div>
          <label className="toggle">
            <input type="checkbox" checked={mic} onChange={(e) => change({ mic: e.target.checked })} />
            <span className="toggle-text">Mikrofonumu da ekle <small>kulaklık önerilir</small></span>
          </label>
          <label className="toggle">
            <input type="checkbox" checked={settings.openAppPage} onChange={(e) => change({ openAppPage: e.target.checked })} />
            <span className="toggle-text">Toplantıyı Minuvo web sayfasında da aç <small>arka planda</small></span>
          </label>
          {mic && micPerm === 'denied' && <MicOffNote />}
          {pendingAction(outcome) === null && (
            <button className="btn primary wide" disabled={tabId === null || busy || langs.source === langs.target || platformOfTab === null} onClick={() => void continueStart()}>
              Başlat
            </button>
          )}
          <small className="fine">Kısayol: Alt+M · Dil seçimleri bir sonraki başlatmada geçerli olur.</small>
        </section>
      )}

      {running && notice && (
        <p className="recording">
          <span className="rec-dot" aria-hidden="true" />
          Kayıt sürüyor —{' '}
          <button className="link" onClick={() => void navigator.clipboard.writeText(notice.text).then(() => setCopied(true))}>
            {copied ? 'Panoya kopyalandı' : 'bildirimi panoya kopyala'}
          </button>
        </p>
      )}

      {running && ((mic && micPerm === 'denied') || (outcome?.kind === 'started' && outcome.micOff === 'denied')) && <MicOffNote />}
      {running && outcome?.kind === 'started' && outcome.micOff === 'chosen' && <p className="warning">Mikrofon kapalı — yalnızca toplantı sesi çevriliyor.</p>}

      {!running && state.sessionState !== 'ended' && <p className="hint shortcut">Kısayol: Alt+M veya Minuvo simgesi</p>}

      {(running || (state.sessionState !== 'ended' && state.rows.length > 0)) && (
        <Subtitles rows={state.rows} speakers={speakerViews} showAll={showAll} waiting={running} />
      )}

      {running && (
        <footer className="dock">
          {state.phase !== 'ending' && confirmStop ? (
            <div className="confirm-stop" role="alertdialog" aria-label="Toplantıyı bitir?">
              <strong>Toplantıyı bitir?</strong>
              <div className="confirm-actions">
                <button className="btn stop" onClick={() => { setConfirmStop(false); void chrome.runtime.sendMessage({ type: 'capture.stop' }); }}>Evet, bitir</button>
                <button className="btn" onClick={() => setConfirmStop(false)}>Vazgeç</button>
              </div>
            </div>
          ) : (
            <>
              <button className="btn tool" aria-pressed={showAll} onClick={() => setShowAll((v) => !v)}>Tüm döküm</button>
              <button className="btn tool aa" aria-pressed={largeText} aria-label="Büyük yazı" title="Büyük yazı" onClick={toggleLarge}>Aa</button>
              {state.phase !== 'ending' && <button className="btn stop" onClick={() => setConfirmStop(true)}>Durdur</button>}
            </>
          )}
        </footer>
      )}

      {state.sessionState !== 'ended' && state.liveNotes && (
        <details className="live-notes">
          <summary>Canlı not taslağı</summary>
          <NotesView notes={state.liveNotes} speakers={speakerViews} />
        </details>
      )}

      {state.sessionState === 'ended' && (
        <section className="ended">
          {state.notes?.speakerPass === 'running' && <p className="status-line"><span className="spinner" aria-hidden="true" />Konuşmacılar düzeltiliyor…</p>}
          {state.notes?.speakerPass !== 'running' && notesPending(state) && <p className="status-line"><span className="spinner" aria-hidden="true" />Notlar hazırlanıyor…</p>}
          {state.notes?.speakerPass !== 'running' && state.finalNotes.map((n) => <NotesView key={n.language} notes={n} speakers={speakerViews} />)}
          {state.notes?.variants.filter((v) => v.status === 'failed').map((v) => (
            <p key={v.language} className="warning">{languageName(v.language)} notlar hazırlanamadı.</p>
          ))}
          {state.rows.length > 0 && (
            <details className="all-transcript">
              <summary>Tüm döküm ({state.rows.length})</summary>
              <Subtitles rows={state.rows} speakers={speakerViews} showAll />
            </details>
          )}
          {state.downloads && (
            <div className="downloads">
              <h4>İndir</h4>
              <div className="download-links">
                <a className="btn" href={absolute(state.downloads.markdown)} download>Döküm (.md)</a>
                <a className="btn" href={absolute(state.downloads.text)} download>Döküm (.txt)</a>
                {state.finalNotes.length > 0 && <a className="btn" href={absolute(state.downloads.notes)} download>Notlar (.md)</a>}
              </div>
            </div>
          )}
          <div className="end-actions">
            <a className="btn primary" href={state.sessionId ? `${BACKEND_URL}/app/meeting/${encodeURIComponent(state.sessionId)}` : BACKEND_URL} target="_blank" rel="noreferrer">Minuvo'da aç</a>
            <button className="btn" onClick={closePanel}>Paneli kapat</button>
          </div>
        </section>
      )}
    </main>
  );
}

function phaseLabel(p: PanelState['phase']): string {
  switch (p) {
    case 'idle': return 'Hazır';
    case 'starting': return 'Başlıyor';
    case 'live': return 'Canlı';
    case 'reconnecting': return 'Yeniden bağlanıyor';
    case 'ending': return 'Bitiriliyor';
    case 'ended': return 'Bitti';
    case 'failed': return 'Hata';
  }
}
