import type { TranscriptDownloads } from '@p01/shared';
import { DownloadLinks } from './EndPanel';

export interface SessionToolbarProps {
  stopping: boolean;
  micAvailable: boolean;
  micMuted: boolean;
  /** Tab audio was requested but is not active right now. */
  canReshareTab: boolean;
  downloads: TranscriptDownloads | null;
  audioLevel: number;
  onStop: () => void;
  onToggleMic: () => void;
  onReshareTab: () => void;
}

export function SessionToolbar({
  stopping,
  micAvailable,
  micMuted,
  canReshareTab,
  downloads,
  audioLevel,
  onStop,
  onToggleMic,
  onReshareTab,
}: SessionToolbarProps) {
  return (
    <div className="toolbar" role="toolbar" aria-label="Session controls">
      <button type="button" className="btn btn--danger" onClick={onStop} disabled={stopping}>
        {stopping ? 'Stopping…' : 'Stop and summarize'}
      </button>
      {micAvailable && (
        <button type="button" className="btn" aria-pressed={micMuted} onClick={onToggleMic}>
          {micMuted ? '🔇 Microphone is off' : '🎙 Microphone is on'}
        </button>
      )}
      {canReshareTab && (
        <button type="button" className="btn" onClick={onReshareTab}>
          Share tab audio
        </button>
      )}
      <span
        className="level"
        role="img"
        aria-label={audioLevel > 0.02 ? 'Audio is being captured' : 'No sound detected right now'}
        title="Input level"
      >
        <span className="level__bar" style={{ transform: `scaleX(${Math.min(1, audioLevel * 2)})` }} />
      </span>
      <span className="toolbar__spacer" />
      <DownloadLinks downloads={downloads} compact />
    </div>
  );
}
