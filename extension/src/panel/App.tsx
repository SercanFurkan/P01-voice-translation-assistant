import { useCallback, useMemo, useEffect, useReducer, useRef, useState } from 'react';
import { LANGUAGES, type ConfigResponse, type ConsentNoticeResponse, type LanguageCode, type MeetingNotes } from '@p01/shared';
import { BACKEND_URL, platformSpeakersEnabled } from '../config';
import { meetingPlatform } from '../meeting-tabs';
import { MeetIndicator } from './MeetIndicator';
import { PANEL_PORT, type AuthStatus, type CaptureOptions, type PanelPortMessage, type StartResult } from '../messages';
import { buildSpeakerViews, resolveSpeaker } from './speakers';
import { TranscriptRow } from './TranscriptRow';
import { initialPanelState, notesPending, reducePanel, type PanelState } from './reducer';

type Action = { type: 'replay'; state: PanelState } | { type: 'event'; event: Parameters<typeof reducePanel>[1] };

function reducer(state: PanelState, action: Action): PanelState {
  return action.type === 'replay' ? action.state : reducePanel(state, action.event);
}

const languageName = (code: string) => LANGUAGES.find((l) => l.code === code)?.nativeName ?? code;

function NotesView({ notes }: { notes: MeetingNotes }) {
  return (
    <section className="notes" lang={notes.language}>
      <h3>{notes.title}</h3>
      <p>{notes.overview}</p>
      {notes.keyPoints.length > 0 && (
        <ul>{notes.keyPoints.map((k, i) => <li key={i}>{k.text}</li>)}</ul>
      )}
      {notes.decisions.length > 0 && (
        <>
          <h4>Kararlar</h4>
          <ul>{notes.decisions.map((k, i) => <li key={i}>{k.text}</li>)}</ul>
        </>
      )}
      {notes.actionItems.length > 0 && (
        <>
          <h4>Takip işleri</h4>
          <ul>{notes.actionItems.map((a, i) => <li key={i}>{a.task}{a.owner ? ` — ${a.owner}` : ''}{a.due ? ` (${a.due})` : ''}</li>)}</ul>
        </>
      )}
    </section>
  );
}

export function App() {
  const [state, dispatch] = useReducer(reducer, initialPanelState);
  const [tabId, setTabId] = useState<number | null>(null);
  const [tabUrl, setTabUrl] = useState<string | undefined>(undefined);
  const [serverAccepts, setServerAccepts] = useState<boolean | null>(null);
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [langs, setLangs] = useState<{ source: LanguageCode; target: LanguageCode }>({ source: 'tr', target: 'en' });
  const [mic, setMic] = useState(true);
  const [startError, setStartError] = useState<string | null>(null);
  const [notice, setNotice] = useState<ConsentNoticeResponse | null>(null);
  const [informed, setInformed] = useState(false);
  const [copied, setCopied] = useState(false);
  const portRef = useRef<chrome.runtime.Port | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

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
    void fetch(`${BACKEND_URL}/api/consent/notice?lang=tr`)
      .then((r) => r.json() as Promise<ConsentNoticeResponse>)
      .then(setNotice)
      .catch(() => undefined);
    void fetch(`${BACKEND_URL}/api/config`)
      .then((r) => r.json() as Promise<ConfigResponse>)
      .then((c) => {
        setLangs({ source: c.defaults.sourceLanguage, target: c.defaults.targetLanguage });
        setServerAccepts(platformSpeakersEnabled(c));
      })
      .catch(() => undefined);
    return () => portRef.current?.disconnect();
  }, [connect]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [state.rows.length]);

  const platformOfTab = meetingPlatform(tabUrl);
  const speakerViews = useMemo(() => buildSpeakerViews(state.speakers), [state.speakers]);
  const running = state.phase === 'starting' || state.phase === 'live' || state.phase === 'reconnecting' || state.phase === 'ending';

  const start = async () => {
    if (tabId === null) return;
    setStartError(null);
    if (!informed || !notice) return;
    const options: CaptureOptions = {
      mic,
      sourceLanguage: langs.source,
      targetLanguage: langs.target,
      consent: { noticeVersion: notice.version, method: 'user_confirmed', confirmedAt: new Date().toISOString() },
    };
    const res = (await chrome.runtime.sendMessage({ type: 'capture.start', tabId, options })) as StartResult;
    if (!res.ok) {
      setStartError(res.message);
      if (res.error === 'NO_TOKEN') setAuth((a) => ({ hasToken: false, pairing: a?.pairing ?? null }));
    }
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

  const absolute = (path: string) => `${BACKEND_URL}${path}`;

  return (
    <main className="panel">
      <header>
        <strong>Minuvo</strong>
        <span className={`pill pill-${state.phase}`}>{phaseLabel(state.phase)}</span>
        {state.status && <span className="pill">STT: {state.status.stt}</span>}
        {state.lastPipelineMs !== null && <span className="pill">{(state.lastPipelineMs / 1000).toFixed(1)} sn</span>}
      </header>

      {platformOfTab !== null && <MeetIndicator tabId={tabId} serverAccepts={serverAccepts} platform={platformOfTab} />}

      {auth && !auth.hasToken && !running && (
        <section className="card">
          <p>Minuvo'ya bu tarayıcıda giriş yapın ya da eklentiyi bir kodla eşleştirin.</p>
          {auth.pairing ? (
            <p>
              Kod: <code className="code">{auth.pairing.code}</code>{' '}
              <a href={auth.pairing.link} target="_blank" rel="noreferrer">Eşleştirme sayfasını aç</a>
            </p>
          ) : (
            <button onClick={() => void pair()}>Kodla eşleştir</button>
          )}
        </section>
      )}

      {!running && state.sessionState !== 'ended' && (
        <section className="controls">
          <label>
            Konuşulan dil{' '}
            <select value={langs.source} onChange={(e) => setLangs({ ...langs, source: e.target.value as LanguageCode })}>
              {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.nativeName}</option>)}
            </select>
          </label>
          <label>
            Çeviri dili{' '}
            <select value={langs.target} onChange={(e) => setLangs({ ...langs, target: e.target.value as LanguageCode })}>
              {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.nativeName}</option>)}
            </select>
          </label>
          <label>
            <input type="checkbox" checked={mic} onChange={(e) => setMic(e.target.checked)} /> Mikrofonumu da ekle (kulaklık önerilir)
          </label>
          <fieldset className="consent">
            <legend>Katılımcıları bilgilendirin</legend>
            <p className="notice">{notice?.text ?? 'Bildirim metni yükleniyor…'}</p>
            <button
              disabled={!notice}
              onClick={() => {
                if (!notice) return;
                void navigator.clipboard.writeText(notice.text).then(() => setCopied(true));
              }}
            >
              {copied ? 'Panoya kopyalandı' : 'Bildirimi panoya kopyala'}
            </button>
            <small>Toplantı sohbetine kendiniz yapıştırın.</small>
            <label>
              <input type="checkbox" checked={informed} onChange={(e) => setInformed(e.target.checked)} /> Katılımcıları bilgilendirdim
            </label>
          </fieldset>
          <button className="primary" disabled={tabId === null || langs.source === langs.target || !informed || !notice} onClick={() => void start()}>
            Başlat
          </button>
          <a href={chrome.runtime.getURL('permissions.html')} target="_blank" rel="noreferrer">Mikrofon izni ver</a>
        </section>
      )}

      {running && state.phase !== 'ending' && (
        <button className="stop" onClick={() => void chrome.runtime.sendMessage({ type: 'capture.stop' })}>Durdur</button>
      )}

      {(startError || state.error) && <p className="error" role="alert">{startError ?? state.error?.message}</p>}
      {state.warnings.map((w) => <p key={w} className="warning">{w}</p>)}

      <div className="transcript" ref={listRef} aria-live="polite">
        {state.rows.map((r, i) => {
          const view = resolveSpeaker(speakerViews, r.speakerId);
          const prev = i > 0 ? resolveSpeaker(speakerViews, state.rows[i - 1]!.speakerId) : null;
          const repeat = view !== null && prev !== null && prev.name === view.name && prev.colorIndex === view.colorIndex;
          return <TranscriptRow key={r.id} row={r} speaker={repeat ? null : view} />;
        })}
      </div>

      {state.sessionState !== 'ended' && state.liveNotes && (
        <details className="live-notes">
          <summary>Canlı not taslağı</summary>
          <NotesView notes={state.liveNotes} />
        </details>
      )}

      {state.sessionState === 'ended' && (
        <section className="ended">
          {notesPending(state) && <p>Notlar hazırlanıyor…</p>}
          {state.finalNotes.map((n) => <NotesView key={n.language} notes={n} />)}
          {state.notes?.variants.filter((v) => v.status === 'failed').map((v) => (
            <p key={v.language} className="warning">{languageName(v.language)} notlar hazırlanamadı.</p>
          ))}
          {state.downloads && (
            <p className="downloads">
              <a href={absolute(state.downloads.markdown)} target="_blank" rel="noreferrer">Döküm (.md)</a>{' · '}
              <a href={absolute(state.downloads.text)} target="_blank" rel="noreferrer">Döküm (.txt)</a>
              {state.finalNotes.length > 0 && (
                <>{' · '}<a href={absolute(state.downloads.notes)} target="_blank" rel="noreferrer">Notlar (.md)</a></>
              )}
            </p>
          )}
          <a href={state.sessionId ? `${BACKEND_URL}/app/meeting/${encodeURIComponent(state.sessionId)}` : BACKEND_URL} target="_blank" rel="noreferrer">Minuvo'da aç</a>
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
