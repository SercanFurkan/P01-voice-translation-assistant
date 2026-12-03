import { memo } from 'react';
import type { ResolvedSpeaker } from './speaker-index';
import './speakers.css';

/**
 * Speaker name with its colour dot. The name is always there: colour only helps scanning, it is never the
 * only cue. Memoised on the (cached) speaker object, so a rename re-renders only that speaker's rows.
 */
export const SpeakerLabel = memo(function SpeakerLabel({ speaker }: { speaker: ResolvedSpeaker }) {
  return (
    <span className="spk-label" data-color={speaker.colorIndex} data-testid="speaker-label">
      <span className="spk-dot" aria-hidden="true" />
      <span className="spk-name" dir="auto">
        {speaker.name}
      </span>
    </span>
  );
});
