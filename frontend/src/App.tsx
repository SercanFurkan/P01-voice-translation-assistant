import { useEffect, useMemo, useState } from 'react';
import { DEFAULT_BIDIRECTIONAL, DEFAULT_SOURCE_LANGUAGE, DEFAULT_TARGET_LANGUAGE } from '@p01/shared';
import type { MeetingServices } from './state/services';
import { useMeeting } from './state/use-meeting';
import { Banners } from './ui/Banners';
import { DownloadLinks, EndPanel } from './ui/EndPanel';
import { FontSizeControl } from './ui/FontSizeControl';
import { SessionToolbar } from './ui/SessionToolbar';
import { loadSettings, saveSettings, type FontSize, type SetupValues } from './ui/settings';
import { SetupPanel } from './ui/SetupPanel';
import { StatusBar } from './ui/StatusBar';
import { SummaryPanel } from './ui/SummaryPanel';
import { TranscriptView } from './ui/TranscriptView';

export function App({ services }: { services: MeetingServices }) {
  const meeting = useMeeting(services);
  const { state, config } = meeting;
  const browser = services.browser;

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
      setValues((v) => ({
        ...v,
        sourceLanguage: config.defaults.sourceLanguage,
        targetLanguage: config.defaults.targetLanguage,
        bidirectional: config.defaults.bidirectional,
      }));
    }
  }, [config, stored.setup]);

  useEffect(() => saveSettings({ setup: values, fontSize }), [values, fontSize]);

  // Leaving the page mid-meeting would lose the live audio.
  const running = state.phase === 'starting' || state.phase === 'live' || state.phase === 'ending';
  useEffect(() => {
    if (!running) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [running]);

  const showSetup = state.phase === 'idle' || (state.phase === 'failed' && state.sessionId === null);
  const finished = state.phase === 'ended' || (state.phase === 'failed' && state.sessionId !== null);

  const retryStart = () => void meeting.start(values);
  const bannerActions = {
    retry: showSetup ? retryStart : undefined,
    reshare: running ? () => void meeting.reshareTab() : undefined,
    'tab-only': showSetup
      ? () => {
          const next = { ...values, mic: false, tab: browser.canCaptureTab };
          setValues(next);
          void meeting.start(next);
        }
      : undefined,
    'new-session': finished || state.phase === 'failed' ? meeting.newSession : undefined,
  };

  return (
    <div className="app" data-font={fontSize}>
      <header className="app-header">
        <div className="brand">
          <span className="brand__mark" aria-hidden="true">
            ◐
          </span>
          <span className="brand__name">Meeting Translator</span>
        </div>
        {state.phase !== 'idle' && (
          <StatusBar
            connection={state.connection}
            stt={state.stt}
            translation={state.translationHealth}
            services={state.services}
            pipelineMs={state.lastPipelineMs}
          />
        )}
        {state.phase === 'idle' && config && <StatusBar connection="idle" stt={null} translation={null} services={config.services} />}
        <FontSizeControl value={fontSize} onChange={setFontSize} />
      </header>

      <main className="app-main">
        <Banners notices={state.notices} onAction={bannerActions} onDismiss={meeting.dismiss} />

        {showSetup && (
          <SetupPanel
            config={config}
            configError={meeting.configError}
            values={values}
            browser={browser}
            busy={meeting.starting}
            onChange={setValues}
            onStart={(v) => void meeting.start(v)}
            onRetryConfig={meeting.reloadConfig}
          />
        )}

        {!showSetup && (
          <>
            {running && (
              <>
                <SessionToolbar
                  stopping={state.phase === 'ending'}
                  micAvailable={meeting.sources.mic}
                  micMuted={meeting.micMuted}
                  canReshareTab={meeting.sources.tabRequested && !meeting.sources.tab}
                  downloads={state.downloads}
                  audioLevel={meeting.audioLevel}
                  onStop={meeting.stop}
                  onToggleMic={meeting.toggleMic}
                  onReshareTab={() => void meeting.reshareTab()}
                />
                {meeting.sources.tab && (
                  <p className="hint hint--inline">🎧 Use headphones for best results.</p>
                )}
                {state.phase === 'starting' && (
                  <p className="muted" role="status">
                    Connecting…
                  </p>
                )}
              </>
            )}

            {finished && (
              <>
                <EndPanel
                  ended={state.ended}
                  downloads={state.downloads}
                  failed={state.phase === 'failed'}
                  onNewSession={meeting.newSession}
                />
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
              </>
            )}

            <h2 className={finished ? 'section-title' : 'visually-hidden'}>Transcript</h2>
            <TranscriptView
              segments={state.segments}
              partial={state.partial}
              draft={state.draft}
              gaps={state.gaps}
              languages={config?.languages}
              onRetryTranslation={running ? meeting.retryTranslation : undefined}
              emptyHint={
                finished
                  ? 'Nothing was transcribed.'
                  : 'Listening… the first sentences will appear here.'
              }
            />
            {finished && <DownloadLinks downloads={state.downloads} />}
          </>
        )}
      </main>
    </div>
  );
}
