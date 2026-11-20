import type { TranscriptDownloads } from '@p01/shared';
import { copy } from './copy';
import { DownloadLinks } from './EndPanel';
import { Icon } from './Icon';

export interface SessionToolbarProps {
  stage: 'starting' | 'live' | 'ending';
  micAvailable: boolean;
  micMuted: boolean;
  tabActive: boolean;
  tabRequested: boolean;
  canReshareTab: boolean;
  downloads: TranscriptDownloads | null;
  audioLevel: number;
  onStop: () => void;
  onToggleMic: () => void;
  onReshareTab: () => void;
}

export function SessionToolbar({
  stage,
  micAvailable,
  micMuted,
  tabActive,
  tabRequested,
  canReshareTab,
  downloads,
  audioLevel,
  onStop,
  onToggleMic,
  onReshareTab,
}: SessionToolbarProps) {
  const starting = stage === 'starting';
  const stopping = stage === 'ending';
  return (
    <div className="toolbar" role="group" aria-label={copy.live.controls}>
      {stage === 'live' && (
        <div className="toolbar__sources" role="group" aria-label={copy.live.audioSources}>
          {micAvailable && (
            <button
              type="button"
              className="btn mic-control"
              aria-pressed={!micMuted}
              title={micMuted ? copy.live.unmute : copy.live.mute}
              onClick={onToggleMic}
            >
              <Icon name={micMuted ? 'muted' : 'microphone'} />
              <span>{copy.setup.microphone}</span>
              <span className="mic-control__status" aria-hidden="true">{micMuted ? copy.live.micOff : copy.live.micOn}</span>
            </button>
          )}
          {tabActive && <span className="source-state"><Icon name="tab" />{copy.live.tabActive}</span>}
          {canReshareTab ? (
            <button type="button" className="btn" onClick={onReshareTab}><Icon name="tab" />{copy.actions.reshare}</button>
          ) : tabRequested && !tabActive && (
            <span className="source-state source-state--inactive"><Icon name="tab" />{copy.live.tabMissing}</span>
          )}
          {(tabActive || (micAvailable && !micMuted)) && (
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
      {stopping && <span className="source-state"><Icon name="stop" />{copy.live.audioStopped}</span>}
      <div className="toolbar__actions">
        <DownloadLinks downloads={downloads} compact />
        <button type="button" className={`btn ${starting ? '' : 'btn--danger'}`} onClick={onStop} disabled={stopping}>
          <Icon name={starting ? 'close' : 'stop'} />
          {starting ? copy.live.cancel : stopping ? copy.live.stopping : copy.live.stop}
        </button>
      </div>
    </div>
  );
}
