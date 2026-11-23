import { useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_BIDIRECTIONAL, DEFAULT_SOURCE_LANGUAGE, DEFAULT_TARGET_LANGUAGE } from '@p01/shared';
import type { MeetingServices } from './state/services';
import { useMeeting } from './state/use-meeting';
import { Banners } from './ui/Banners';
import { copy } from './ui/copy';
import { EndPanel } from './ui/EndPanel';
import { FontSizeControl } from './ui/FontSizeControl';
import { Icon } from './ui/Icon';
import { languageLabel } from './ui/messages';
import { SessionToolbar } from './ui/SessionToolbar';
import { loadSettings, saveSettings, type FontSize, type SetupValues } from './ui/settings';
import { SetupPanel, validateSetup } from './ui/SetupPanel';
import { ServiceModeBadge, StatusBar } from './ui/StatusBar';
import { SummaryPanel } from './ui/SummaryPanel';
import { ThemeSwitch } from './ui/ThemeSwitch';
import { useTheme } from './ui/use-theme';
import { TranscriptView } from './ui/TranscriptView';

export function App({ services }: { services: MeetingServices }) {
  const meeting = useMeeting(services);
  const { state, config } = meeting;
  const browser = services.browser;

  const theme = useTheme();
  const stored = useMemo(() => loadSettings(), []);
  const [fontSize, setFontSize] = useState<FontSize>(stored.fontSize);
  const [values, setValues] = useState<SetupValues>(
    () =>
      stored.setup ?? {
        sourceLanguage: DEFAULT_SOURCE_LANGUAGE,
        targetLanguage: DEFAULT_TARGET_LANGUAGE,
        bidirectional: DEFAULT_BIDIRECTIONAL,
        mic: true,
        tab: browser.canCaptureTab,
      },
  );

  // Server defaults apply only if the user never chose anything.
  useEffect(() => {
    if (config && !stored.setup) {
      setValues((previous) => ({
        ...previous,
        sourceLanguage: config.defaults.sourceLanguage,
        targetLanguage: config.defaults.targetLanguage,
        bidirectional: config.defaults.bidirectional,
      }));
    }
  }, [config, stored.setup]);

  useEffect(() => saveSettings({ setup: values, fontSize }), [values, fontSize]);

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
  useEffect(() => {
    if (previousScreen.current !== screen) heading.current?.focus();
    previousScreen.current = screen;
  }, [screen]);

  const canReshare = running && state.phase !== 'ending' && !meeting.starting;
  const endConnectionLost = state.phase === 'ending' && state.connection === 'closed';
  const bannerActions = {
    retry: showSetup && config && !validateSetup(values, browser) ? () => void meeting.start(values) : undefined,
    reshare: canReshare && state.phase !== 'live' ? () => void meeting.reshareTab() : undefined,
    'tab-only': showSetup && browser.canCaptureTab
      ? () => {
          const next = { ...values, mic: false, tab: true };
          setValues(next);
          void meeting.start(next);
        }
      : undefined,
    'new-session': (!finished && state.phase === 'failed') || endConnectionLost ? meeting.newSession : undefined,
  };

  const banners = <Banners notices={state.notices} onAction={bannerActions} onDismiss={meeting.dismiss} />;
  const languages = config?.languages;
  const direction = state.config ?? values;
  const starting = state.phase === 'starting';
  const ending = state.phase === 'ending';
  const stage = starting ? 'starting' : ending ? 'ending' : 'live';

  return (
    <div className="app" data-font={fontSize} data-screen={screen}>
      <a className="skip-link" href="#main-content">{copy.app.skip}</a>
      <header className="app-header">
        <div className="app-header__inner">
          <div className="brand">
            <span className="brand__mark"><Icon name="wave" /></span>
            <span className="brand__name" lang="en">{copy.app.name}</span>
          </div>
          <div className="app-header__controls">
            <ServiceModeBadge services={state.services ?? config?.services ?? null} />
            <FontSizeControl value={fontSize} onChange={setFontSize} />
            <ThemeSwitch value={theme.preference} onChange={theme.setPreference} />
          </div>
        </div>
      </header>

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
            onChange={setValues}
            onStart={(next) => void meeting.start(next)}
            onRetryConfig={meeting.reloadConfig}
          />
        ) : (
          <>
            {running && (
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
                {(starting || ending) && (
                  <p className="session-progress" role="status">
                    <span className="spinner" aria-hidden="true" />
                    {ending ? copy.live.ending : meeting.starting ? copy.live.requesting : copy.live.connecting}
                  </p>
                )}
                <SessionToolbar
                  stage={stage}
                  micAvailable={meeting.sources.mic}
                  micMuted={meeting.micMuted}
                  tabActive={meeting.sources.tab}
                  tabRequested={meeting.sources.tabRequested}
                  canReshareTab={canReshare && meeting.sources.tabRequested && !meeting.sources.tab}
                  downloads={state.downloads}
                  audioLevel={meeting.audioLevel}
                  onStop={meeting.stop}
                  onToggleMic={meeting.toggleMic}
                  onReshareTab={() => void meeting.reshareTab()}
                />
                {state.phase === 'live' && meeting.sources.tab && meeting.sources.mic && !meeting.micMuted && (
                  <p className="live-hint"><Icon name="headphones" />{copy.setup.headphones}</p>
                )}
              </section>
            )}

            {finished && (
              <>
                <EndPanel
                  ended={state.ended}
                  downloads={state.downloads}
                  failed={state.phase === 'failed'}
                  headingRef={heading}
                  onNewSession={meeting.newSession}
                />
                {banners}
                {state.phase === 'ended' && (
                  <SummaryPanel
                    status={state.summaryStatus}
                    summary={state.summary}
                    error={state.summaryError}
                    onRetry={meeting.retrySummary}
                    markdownUrl={
                      state.sessionId && state.summaryStatus === 'ready'
                        ? (services.api.summaryMarkdownUrl?.(state.sessionId) ??
                          `/api/sessions/${encodeURIComponent(state.sessionId)}/summary?format=md`)
                        : null
                    }
                  />
                )}
                <h2 className="section-title">{copy.transcript.title}</h2>
              </>
            )}

            <TranscriptView
              segments={state.segments}
              partial={state.partial}
              draft={state.draft}
              gaps={state.gaps}
              languages={languages}
              mode={finished ? 'finished' : starting ? 'preparing' : ending ? 'ending' : 'live'}
              onRetryTranslation={state.phase === 'live' && state.connection === 'connected' ? meeting.retryTranslation : undefined}
            />
          </>
        )}
      </main>
    </div>
  );
}
