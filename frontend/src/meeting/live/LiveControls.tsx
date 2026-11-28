import { Button } from '../../components/Button';
import { GlassPanel } from '../../components/GlassPanel';
import { Icon } from '../../components/Icon';
import { copy } from '../../copy/copy';

export interface LiveControlsProps {
  stage: 'live' | 'ending';
  micAvailable: boolean;
  micMuted: boolean;
  tabActive: boolean;
  /** Tab audio was asked for at start. */
  tabRequested: boolean;
  canReshareTab: boolean;
  audioLevel: number;
  largeText: boolean;
  /** Shown as a toggle when the session has live notes. */
  liveNotes: { open: boolean; onToggle(): void } | null;
  onStop(): void;
  onToggleMic(): void;
  onReshareTab(): void;
  onToggleLargeText(): void;
}

/**
 * Controls for a running meeting. A normal-flow bar below the transcript (never laid over it), so
 * the last transcript line is always fully visible.
 */
export function LiveControls({
  stage,
  micAvailable,
  micMuted,
  tabActive,
  tabRequested,
  canReshareTab,
  audioLevel,
  largeText,
  liveNotes,
  onStop,
  onToggleMic,
  onReshareTab,
  onToggleLargeText,
}: LiveControlsProps) {
  const stopping = stage === 'ending';
  const headphones = micAvailable && !micMuted && tabActive;
  const showLevel = !stopping && !(micAvailable && micMuted && !tabActive) && (tabActive || micAvailable);

  return (
    <GlassPanel strength="strong" className="controls" role="group" aria-label={copy.live.controls}>
      <div className="controls__sources" role="group" aria-label={copy.live.audioSources}>
        {stopping ? (
          <span className="controls__state" role="status">
            <Icon name="loader-circle" size={18} className="mn-spinner" />
            {copy.live.ending}
          </span>
        ) : (
          <>
            {micAvailable ? (
              <button
                type="button"
                className="controls__button"
                aria-pressed={!micMuted}
                title={micMuted ? copy.live.unmute : copy.live.mute}
                onClick={onToggleMic}
              >
                <Icon name={micMuted ? 'mic-off' : 'mic'} size={20} />
                <span>{copy.setup.microphone}</span>
                <span className="controls__badge" aria-hidden="true">
                  {micMuted ? copy.live.micOff : copy.live.micOn}
                </span>
              </button>
            ) : null}
            {tabActive ? (
              <span className="controls__state">
                <Icon name="app-window" size={18} />
                {copy.live.tabActive}
              </span>
            ) : null}
            {canReshareTab ? (
              <button type="button" className="controls__button" onClick={onReshareTab}>
                <Icon name="app-window" size={20} />
                <span>{copy.actions.reshare}</span>
              </button>
            ) : tabRequested && !tabActive ? (
              <span className="controls__state controls__state--off">
                <Icon name="app-window" size={18} />
                {copy.live.tabMissing}
              </span>
            ) : null}
            {showLevel ? (
              <span
                className="controls__level"
                role="img"
                aria-label={audioLevel > 0.02 ? copy.live.audioDetected : copy.live.noAudio}
                title={copy.live.inputLevel}
              >
                <span className="controls__level-bar" style={{ transform: `scaleX(${Math.min(1, audioLevel * 2)})` }} />
              </span>
            ) : null}
            {headphones ? (
              <span className="controls__hint">
                <Icon name="headphones" size={18} />
                {copy.setup.headphones}
              </span>
            ) : null}
          </>
        )}
      </div>

      <div className="controls__actions">
        <button
          type="button"
          className="controls__button"
          aria-pressed={largeText}
          aria-label="Larger text"
          title="Larger text"
          onClick={onToggleLargeText}
        >
          <span aria-hidden="true" className="controls__aa">
            Aa
          </span>
        </button>
        {liveNotes ? (
          <button
            type="button"
            className="controls__button"
            aria-pressed={liveNotes.open}
            aria-label={copy.notes.toggleLive}
            title={copy.notes.toggleLive}
            onClick={liveNotes.onToggle}
          >
            <Icon name="panel-right" size={20} />
            <span className="controls__label">{copy.notes.toggleLive}</span>
          </button>
        ) : null}
        <Button variant="primary" onClick={onStop} disabled={stopping}>
          <Icon name="square" size={18} />
          {stopping ? copy.live.stopping : copy.live.stop}
        </Button>
      </div>
    </GlassPanel>
  );
}
