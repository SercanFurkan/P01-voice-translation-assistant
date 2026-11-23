import type { TranscriptDownloads } from '@p01/shared';
import { copy } from './copy';
import { DownloadMenu } from './DownloadMenu';
import { Icon } from './Icon';

export interface SessionToolbarProps {
  stage: 'starting' | 'live' | 'ending';
  /** Short text shown in the dock while starting / ending. */
  progress?: string;
  micAvailable: boolean;
  micMuted: boolean;
  tabActive: boolean;
  tabRequested: boolean;
  canReshareTab: boolean;
  downloads: TranscriptDownloads | null;
  audioLevel: number;
  /** Shown as a toggle when the live notes panel exists. */
  liveNotes?: { open: boolean; onToggle: () => void } | null;
  onStop: () => void;
  onToggleMic: () => void;
  onReshareTab: () => void;
}

/** The floating control dock: the only place for in-session actions. */
export function SessionToolbar({
  stage,
  progress,
  micAvailable,
  micMuted,
  tabActive,
  tabRequested,
  canReshareTab,
  downloads,
  audioLevel,
  liveNotes,
  onStop,
  onToggleMic,
  onReshareTab,
}: SessionToolbarProps) {
  const starting = stage === 'starting';
  const stopping = stage === 'ending';
  return (
    <div className="dock" role="group" aria-label={copy.live.controls} data-stage={stage}>
      {(starting || stopping) && progress && (
        <span className="dock__progress" role="status">
          <span className="spinner" aria-hidden="true" />
          {progress}
        </span>
      )}
      {stage === 'live' && (
        <div className="dock__sources" role="group" aria-label={copy.live.audioSources}>
          {micAvailable && (
            <button
              type="button"
              className={`btn dock__mic${micMuted ? ' dock__mic--muted' : ''}`}
              aria-pressed={!micMuted}
              aria-label={copy.setup.microphone}
              title={micMuted ? copy.live.unmute : copy.live.mute}
              onClick={onToggleMic}
            >
              <Icon name={micMuted ? 'muted' : 'microphone'} />
              <span className="btn__label">{copy.setup.microphone}</span>
              <span className="dock__mic-state" aria-hidden="true">{micMuted ? copy.live.micOff : copy.live.micOn}</span>
            </button>
          )}
          {tabActive && (
            <span className="source-state">
              <Icon name="tab" />
              <span className="btn__label">{copy.live.tabActive}</span>
            </span>
          )}
          {canReshareTab ? (
            <button type="button" className="btn" aria-label={copy.actions.reshare} onClick={onReshareTab}>
              <Icon name="tab" /><span className="btn__label">{copy.actions.reshare}</span>
            </button>
          ) : tabRequested && !tabActive && (
            <span className="source-state source-state--inactive">
              <Icon name="tab" />
              <span className="btn__label">{copy.live.tabMissing}</span>
            </span>
          )}
          {!(micAvailable && micMuted && !tabActive) && (tabActive || micAvailable) && (
            <span
              className="level"
              role="img"
              aria-label={audioLevel > 0.02 ? copy.live.audioDetected : copy.live.noAudio}
              title={copy.live.inputLevel}
            >
              <span className="level__bar" style={{ transform: `scaleX(${Math.min(1, audioLevel * 2)})` }} />
            </span>
          )}
        </div>
      )}
      {stopping && <span className="source-state"><Icon name="stop" /><span className="btn__label">{copy.live.audioStopped}</span></span>}
      <div className="dock__actions">
        {liveNotes && (
          <button
            type="button"
            className="btn"
            aria-label={copy.notes.toggleLive}
            aria-pressed={liveNotes.open}
            title={copy.notes.toggleLive}
            onClick={liveNotes.onToggle}
          >
            <Icon name="notes" /><span className="btn__label">{copy.notes.toggleLive}</span>
          </button>
        )}
        <DownloadMenu downloads={downloads} />
        <button type="button" className={`btn ${starting ? '' : 'btn--danger'}`} onClick={onStop} disabled={stopping}>
          <Icon name={starting ? 'close' : 'stop'} />
          {starting ? copy.live.cancel : stopping ? copy.live.stopping : copy.live.stop}
        </button>
      </div>
    </div>
  );
}
