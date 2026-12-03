import { createContext, useContext } from 'react';
import { EMPTY_SPEAKER_INDEX, type SpeakerIndex } from './speaker-index';

/** The current speakers, provided by MeetingProvider. Without a provider (isolated renders) there are none. */
export const SpeakersContext = createContext<SpeakerIndex>(EMPTY_SPEAKER_INDEX);

export function useSpeakerIndex(): SpeakerIndex {
  return useContext(SpeakersContext);
}
