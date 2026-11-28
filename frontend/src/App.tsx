import { useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_BIDIRECTIONAL, DEFAULT_SOURCE_LANGUAGE, DEFAULT_TARGET_LANGUAGE } from '@p01/shared';
import { isChoiceValidFor } from './state/notes-language';
import type { MeetingServices } from './state/services';
import { useMeeting } from './state/use-meeting';
import { AppBar } from './ui/AppBar';
import { Banners } from './ui/Banners';
import { copy } from './ui/copy';
import { EndedScreen } from './ui/EndedScreen';
import { Icon } from './ui/Icon';
import { LiveNotesPanel } from './ui/LiveNotesPanel';
import { languageLabel } from './ui/messages';
import { PreparingSheet } from './ui/PreparingSheet';
import { SessionToolbar } from './ui/SessionToolbar';
import {
  loadLiveNotesPanel,
  loadSettings,
  saveLiveNotesPanel,
  saveSettings,
  type SetupValues,
} from './ui/settings';
import { SetupPanel, validateSetup } from './ui/SetupPanel';
import { StatusBar } from './ui/StatusBar';
import { TranscriptView } from './ui/TranscriptView';
import { useDockHeight } from './ui/use-dock-height';
import { useMediaQuery } from './ui/use-media-query';
import { useTheme } from './ui/use-theme';

export function App({ services }: { services: MeetingServices }) {
  const meeting = useMeeting(services);
  const { state, config } = meeting;
  const browser = services.browser;

  const theme = useTheme();
  const stored = useMemo(() => loadSettings(), []);
  const [values, setValues] = useState<SetupValues>(
    () =>
      stored.setup ?? {
        sourceLanguage: DEFAULT_SOURCE_LANGUAGE,
        targetLanguage: DEFAULT_TARGET_LANGUAGE,
        bidirectional: DEFAULT_BIDIRECTIONAL,
        mic: true,
        tab: browser.canCaptureTab,
        notesLanguage: null,
      },
  );

  // Server defaults apply once, and only if nobody (stored settings or the user) chose anything yet.
  const userChose = useRef(false);
  const changeValues = (next: SetupValues) => {
    userChose.current = true;
    // A stored notes-language choice that no longer fits the language pair goes back to the default.
    setValues(
      isChoiceValidFor(next.notesLanguage, next.sourceLanguage, next.targetLanguage) ? next : { ...next, notesLanguage: null },
    );
  };
  useEffect(() => {
    if (config && !stored.setup && !userChose.current) {
      setValues((previous) => ({
        ...previous,
        sourceLanguage: config.defaults.sourceLanguage,
        targetLanguage: config.defaults.targetLanguage,
        bidirectional: config.defaults.bidirectional,
      }));
    }
  }, [config, stored.setup]);

  useEffect(() => saveSettings({ setup: values }), [values]);

  const running = state.phase === 'starting' || state.phase === 'live' || state.phase === 'ending';
  useEffect(() => {
    if (!running) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [running]);

  const showSetup = state.phase === 'idle' || (state.phase === 'failed' && state.sessionId === null);
  const finished = state.phase === 'ended' || (state.phase === 'failed' && state.sessionId !== null);
  const screen = showSetup ? 'setup' : finished ? 'finished' : 'live';
  const heading = useRef<HTMLHeadingElement>(null);
  const previousScreen = useRef(screen);
  const appRoot = useRef<HTMLDivElement>(null);
  const dockWrap = useRef<HTMLDivElement>(null);
  // The transcript's bottom clearance and the jump button follow the dock's real (possibly wrapped) height.
  useDockHeight(appRoot, dockWrap, screen === 'live');
  useEffect(() => {
    if (previousScreen.current !== screen) heading.current?.focus();
    previousScreen.current = screen;
  }, [screen]);

  // Live notes panel: docked on wide screens, a drawer below that.
  const docked = useMediaQuery('(min-width: 80rem)');
  const [panelOpen, setPanelOpen] = useState(() => loadLiveNotesPanel());
  const [headphonesDismissed, setHeadphonesDismissed] = useState(false);
  useEffect(() => {
    if (!running) {
      setHeadphonesDismissed(false);
    }
  }, [running]);

  const canReshare = running && state.phase !== 'ending' && !meeting.starting;
  const endConnectionLost = state.phase === 'ending' && state.connection === 'closed';
  const bannerActions = {
    retry: showSetup && config && !validateSetup(values, browser) ? () => void meeting.start(values) : undefined,
    reshare: canReshare && state.phase !== 'live' ? () => void meeting.reshareTab() : undefined,
    'tab-only': showSetup && browser.canCaptureTab
      ? () => {
          const next = { ...values, mic: false, tab: true };
          changeValues(next);
          void meeting.start(next);
        }
      : undefined,
    'new-session': (!finished && state.phase === 'failed') || endConnectionLost ? meeting.newSession : undefined,
    reload: () => window.location.reload(),
  };

  const banners = <Banners notices={state.notices} onAction={bannerActions} onDismiss={meeting.dismiss} />;
  const languages = config?.languages;
  const direction = state.config ?? values;
  const starting = state.phase === 'starting';
  const ending = state.phase === 'ending';
  const stage = starting ? 'starting' : ending ? 'ending' : 'live';

  const liveNotesAvailable = Boolean(state.config?.liveNotes) && state.liveNotesHealth !== 'off';
  const showLiveNotes = running && !starting && liveNotesAvailable;
  const toggleNotes = () => setPanelOpen((open) => !open);
  useEffect(() => saveLiveNotesPanel(panelOpen), [panelOpen]);
  const notesPanel = (
    <LiveNotesPanel notes={state.liveNotes} health={state.liveNotesHealth} startedAt={state.startedAt} />
  );
  // Visible by default whenever live notes exist: docked beside the transcript on wide screens, stacked below it otherwise.
  const dockedPanel = showLiveNotes && docked && panelOpen;
  const stackedPanel = showLiveNotes && !docked && panelOpen;

  const showHeadphones =
    state.phase === 'live' && meeting.sources.tab && meeting.sources.mic && !meeting.micMuted && !headphonesDismissed;

  return (
    <div ref={appRoot} className="app" data-screen={screen}>
      <a className="skip-link" href="#main-content">{copy.app.skip}</a>
      <AppBar
        phase={state.phase}
        connection={state.connection}
        startedAt={state.startedAt}
        services={state.services ?? config?.services ?? null}
        theme={theme.preference}
        onThemeChange={theme.setPreference}
      />

      <main className="app-main" id="main-content" tabIndex={-1}>
        {showSetup ? (
          <SetupPanel
            config={config}
            configError={meeting.configError}
            values={values}
            browser={browser}
            busy={meeting.starting}
            headingRef={heading}
            notices={banners}
            onChange={changeValues}
            onStart={(next) => void meeting.start(next)}
            onRetryConfig={meeting.reloadConfig}
          />
        ) : finished ? (
          <EndedScreen meeting={meeting} languages={languages} headingRef={heading} banners={banners} />
        ) : (
          <div className={`live-layout${dockedPanel ? ' live-layout--notes' : ''}`}>
            <section className="live-session" aria-labelledby="live-title">
              <header className="live-heading">
                <div>
                  <h1 id="live-title" ref={heading} tabIndex={-1}>{copy.live.title}</h1>
                  <p className="session-direction">
                    <span>{languageLabel(direction.sourceLanguage, languages)}</span>
                    <span aria-hidden="true"><Icon name={direction.bidirectional ? 'swap' : 'right'} /></span>
                    <span className="visually-hidden">{direction.bidirectional ? copy.live.twoWay : copy.live.oneWay}</span>
                    <span>{languageLabel(direction.targetLanguage, languages)}</span>
                  </p>
                </div>
                <StatusBar
                  connection={state.connection}
                  stt={state.stt}
                  translation={state.translationHealth}
                  pipelineMs={state.lastPipelineMs}
                />
              </header>
              {banners}
              {showHeadphones && (
                <div className="callout banner banner--info" role="status">
                  <Icon name="headphones" />
                  <div className="banner__text"><span>{copy.setup.headphones}</span></div>
                  <button
                    type="button"
                    className="btn btn--ghost btn--icon"
                    aria-label={copy.actions.dismiss(copy.setup.headphones)}
                    onClick={() => setHeadphonesDismissed(true)}
                  >
                    <Icon name="close" />
                  </button>
                </div>
              )}
              {starting ? (
                <PreparingSheet awaitingAudio={meeting.starting} tabRequested={values.tab && browser.canCaptureTab} />
              ) : (
                <TranscriptView
                  segments={state.segments}
                  partial={state.partial}
                  draft={state.draft}
                  gaps={state.gaps}
                  languages={languages}
                  session={state.config}
                  mode={ending ? 'ending' : 'live'}
                  onRetryTranslation={
                    state.phase === 'live' && state.connection === 'connected' ? meeting.retryTranslation : undefined
                  }
                />
              )}
              <div ref={dockWrap} className={`dock-wrap${dockedPanel ? ' dock-wrap--notes' : ''}`}>
                <SessionToolbar
                  stage={stage}
                  progress={ending ? copy.live.ending : starting ? (meeting.starting ? copy.live.requesting : copy.live.connecting) : undefined}
                  micAvailable={meeting.sources.mic}
                  micMuted={meeting.micMuted}
                  tabActive={meeting.sources.tab}
                  tabRequested={meeting.sources.tabRequested}
                  canReshareTab={canReshare && meeting.sources.tabRequested && !meeting.sources.tab}
                  downloads={state.downloads}
                  audioLevel={meeting.audioLevel}
                  liveNotes={showLiveNotes ? { open: panelOpen, onToggle: toggleNotes } : null}
                  onStop={meeting.stop}
                  onToggleMic={meeting.toggleMic}
                  onReshareTab={() => void meeting.reshareTab()}
                />
              </div>
            </section>
            {dockedPanel && <aside className="live-aside">{notesPanel}</aside>}
            {/* Outside the session so it never shrinks the viewport-high transcript (UB-07); the page scrolls to it. */}
            {stackedPanel && <aside className="live-aside live-aside--stacked">{notesPanel}</aside>}
          </div>
        )}
      </main>
    </div>
  );
}
