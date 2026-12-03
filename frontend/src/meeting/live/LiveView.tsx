import { useEffect, useState } from 'react';
import { useMeetingContext } from '../meeting-context';
import { SpeakersBar } from '../../speakers/SpeakersBar';
import { formatClock } from '../../state/session-store';
import { LiveControls } from './LiveControls';
import { LiveNotesPanel } from './LiveNotesPanel';
import { Notices } from './Notices';
import { StatusBar } from './StatusBar';
import { TranscriptStream } from './TranscriptStream';
import { useLiveNotesPanel, useMediaQuery, useTextSize } from './use-live-prefs';
import './live.css';

/** Elapsed meeting time, ticking once a second while `active`. */
function useElapsed(startedAt: string | null, active: boolean): string | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  const start = startedAt ? Date.parse(startedAt) : NaN;
  return Number.isNaN(start) ? null : formatClock(Math.max(0, now - start));
}

/** A running meeting: status, transcript, optional live notes and the controls. */
export function LiveView() {
  const meeting = useMeetingContext();
  const { state, config, sources } = meeting;
  const ending = state.phase === 'ending';
  const text = useTextSize();
  const wide = useMediaQuery('(min-width: 1024px)');
  const panel = useLiveNotesPanel(wide);
  const elapsed = useElapsed(state.startedAt, !ending);
  const hasLiveNotes = state.services?.liveNotes.enabled ?? state.config?.liveNotes ?? false;
  const notesOpen = hasLiveNotes && panel.open;

  return (
    <div className="live">
      <div className="live__top">
        <StatusBar
          connection={state.connection}
          stt={state.stt}
          translation={state.translationHealth}
          pipelineMs={state.lastPipelineMs}
          services={state.services}
        />
        {elapsed ? (
          <span className="live__elapsed" aria-label={`Elapsed ${elapsed}`}>
            {ending ? 'Ending' : 'Live'} <time>{elapsed}</time>
          </span>
        ) : null}
      </div>

      {state.notices.length > 0 ? (
        <div className="live__notices">
          <Notices
            notices={state.notices}
            onDismiss={meeting.dismiss}
            onAction={{
              reshare: () => void meeting.reshareTab(),
              'new-session': meeting.newSession,
              reload: () => window.location.reload(),
            }}
          />
        </div>
      ) : null}

      {meeting.speakers.roots.length > 0 ? (
        <div className="live__speakers">
          <SpeakersBar speakers={meeting.speakers} onRename={meeting.renameSpeaker} onMerge={meeting.mergeSpeakers} />
        </div>
      ) : null}

      <div className="live__body" data-notes={notesOpen ? 'open' : 'closed'}>
        <TranscriptStream
          segments={state.segments}
          partial={state.partial}
          draft={state.draft}
          gaps={state.gaps}
          languages={config?.languages}
          session={state.config}
          mode={ending ? 'ending' : 'live'}
          size={text.large ? 'large' : 'normal'}
          onRetryTranslation={meeting.retryTranslation}
        />
        {notesOpen ? (
          <LiveNotesPanel notes={state.liveNotes} health={state.liveNotesHealth} startedAt={state.startedAt} />
        ) : null}
      </div>

      <LiveControls
        stage={ending ? 'ending' : 'live'}
        micAvailable={sources.mic}
        micMuted={meeting.micMuted}
        tabActive={sources.tab}
        tabRequested={sources.tabRequested}
        canReshareTab={sources.tabRequested && !sources.tab && !ending}
        audioLevel={meeting.audioLevel}
        largeText={text.large}
        liveNotes={hasLiveNotes ? { open: panel.open, onToggle: panel.toggle } : null}
        onStop={meeting.stop}
        onToggleMic={meeting.toggleMic}
        onReshareTab={() => void meeting.reshareTab()}
        onToggleLargeText={text.toggle}
      />
    </div>
  );
}
