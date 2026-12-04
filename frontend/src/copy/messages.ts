import type { ErrorInfo, LanguageCode, LanguageInfo } from '@p01/shared';
import { copy, languageNames } from './copy';

export type Severity = 'info' | 'warning' | 'error';
export type NoticeAction = Exclude<keyof typeof copy.actions, 'dismiss'>;

export interface NoticeText {
  severity: Severity;
  title: string;
  body: string;
  actions: NoticeAction[];
}

function notice(severity: Severity, title: string, body: string, actions: NoticeAction[] = []): NoticeText {
  return { severity, title, body, actions };
}

export function describeError(error: ErrorInfo, fatal = false): NoticeText {
  switch (error.code) {
    case 'AUDIO_PERMISSION_DENIED':
      return notice('error', 'Microphone access was blocked', 'Allow the microphone in the site settings next to the address bar, then try again. On macOS, also check System Settings, Privacy and Security, Microphone.', ['retry', 'tab-only']);
    case 'AUDIO_DEVICE_NOT_FOUND':
      return notice('error', 'No microphone found', 'Connect a microphone and try again, or continue with tab audio.', ['retry', 'tab-only']);
    case 'AUDIO_CAPTURE_FAILED':
      return notice('error', 'Could not capture audio', 'Check your audio source and browser permissions, then try again.', ['retry']);
    case 'TAB_AUDIO_NOT_SHARED':
      return notice('warning', 'No audio from the meeting tab', copy.setup.tabInstruction, ['reshare']);
    case 'TAB_AUDIO_ENDED':
      return notice('warning', 'Tab sharing stopped', 'Share the meeting tab audio again to keep following the other participants.', ['reshare']);
    case 'BROWSER_UNSUPPORTED':
      return notice('info', 'Tab audio is not available in this browser', copy.setup.browser);
    case 'CONNECTION_LOST':
      return fatal
        ? notice('error', 'Connection lost', 'The connection could not be restored. Use the download options to save the transcript.', ['new-session'])
        : notice('warning', 'Connection lost', 'Reconnecting. Audio is held in the browser for a moment.');
    case 'SESSION_NOT_FOUND':
    case 'RESUME_REJECTED':
      return notice('error', 'Could not reach the meeting on the server', 'You can review the transcript left on screen and save it if download links are available.', ['new-session']);
    case 'SESSION_ENDED':
      return notice('info', 'This meeting has already ended', 'Start a new meeting to continue.', ['new-session']);
    case 'SESSION_LIMIT_REACHED':
      return error.retryable
        ? notice('warning', 'Minuvo is busy right now', 'Too many meetings are running at the moment. Try again in a few minutes.', ['retry'])
        : notice('error', 'Active meeting limit reached', 'End another meeting and try again.', ['retry']);
    case 'USAGE_LIMIT_REACHED':
      return notice('error', 'Daily meeting time used up', 'You have used all of your meeting minutes for today. The limit resets at 00:00 UTC, then you can start a new meeting.');
    case 'CAPACITY_REACHED':
      return notice('error', 'Minuvo has reached its capacity for today', 'New meetings can start again tomorrow. Meetings that are already running are not affected.');
    case 'UNSUPPORTED_LANGUAGE':
      return notice('error', 'Language not supported', 'Pick another language pair and try again.', ['retry']);
    case 'UNSUPPORTED_PROTOCOL_VERSION':
    case 'INVALID_AUDIO_FORMAT':
      return notice('error', 'The app does not match the server', 'Reload the page to get the latest version.', ['reload']);
    case 'STT_AUTH_FAILED':
      return notice('error', 'Could not reach speech recognition', 'Check the access settings of the speech recognition service on the server.');
    case 'STT_QUOTA_EXCEEDED':
      return notice('error', 'Speech recognition quota used up', 'Check the usage of the account at the speech recognition provider.');
    case 'STT_UNAVAILABLE':
    case 'STT_STREAM_DROPPED':
    case 'STT_RATE_LIMITED':
      return notice('warning', 'Speech recognition is briefly down', 'The transcript may pause while the service reconnects.');
    case 'STT_BAD_REQUEST':
      return notice('error', 'Could not start speech recognition', 'Check the audio sources and start a new meeting.', ['retry', 'new-session']);
    case 'TRANSLATION_FAILED':
    case 'TRANSLATION_TIMEOUT':
    case 'TRANSLATION_RATE_LIMITED':
      return notice('warning', 'Some translations may be late', 'The original text keeps appearing. You can retry failed translations from the line.');
    case 'LLM_AUTH_FAILED':
      return notice('error', 'Could not reach translation', 'You can still follow the transcript. Check the access settings of the translation service.');
    case 'AUDIO_BUFFER_OVERFLOW':
      return notice('warning', 'Some audio was skipped', 'The connection slowed down, so a few seconds may be missing from the transcript.');
    case 'STORAGE_FAILED':
      return notice('warning', 'Transcript could not be saved to disk', 'Download the transcript to keep a copy.');
    case 'INVALID_STATE':
    case 'NOT_FOUND':
      return notice('warning', 'Action could not be completed', 'Check the state of the meeting and try again.');
    default:
      return notice(fatal ? 'error' : 'warning', 'Action could not be completed', 'Check your connection and try again.', ['retry']);
  }
}

export function describeTranslationFailure(error: ErrorInfo | undefined): { text: string; retryable: boolean } {
  if (error?.code === 'TRANSLATION_REFUSED') return { text: copy.transcript.refused, retryable: false };
  return { text: copy.transcript.unavailable, retryable: error?.retryable !== false };
}

export interface NotesErrorText {
  title: string;
  body: string;
  retryable: boolean;
}

export function describeNotesError(error: ErrorInfo | null, languageName?: string): NotesErrorText {
  switch (error?.code) {
    case 'TRANSCRIPT_EMPTY':
      return { title: 'Nothing to write notes about', body: 'No speech was transcribed in this meeting.', retryable: false };
    case 'NOTES_TIMEOUT':
      return { title: 'The notes took too long', body: 'You can download the transcript or write the notes again.', retryable: true };
    case 'NOTES_REFUSED':
      return { title: 'Notes could not be written for this transcript', body: 'You can review or download the meeting transcript.', retryable: false };
    case 'NOTES_TRANSLATION_FAILED':
      return {
        title: languageName ? `Could not write the ${languageName} notes` : 'Could not translate the notes',
        body: 'The notes in the other language are not affected. You can try again.',
        retryable: true,
      };
    case 'LLM_AUTH_FAILED':
      return { title: 'Could not reach the notes service', body: 'Check the access settings of the service and try again.', retryable: true };
    default:
      return { title: 'Notes could not be written', body: 'You can review or download the meeting transcript.', retryable: error?.retryable ?? false };
  }
}

export function endReasonText(
  reason: 'user' | 'resume_timeout' | 'max_duration' | 'server_shutdown' | 'error' | null,
): string | null {
  switch (reason) {
    case 'resume_timeout':
      return 'The meeting ended automatically because the connection was down for too long.';
    case 'max_duration':
      return 'The meeting ended automatically because it reached the maximum length.';
    case 'server_shutdown':
      return 'The meeting ended because the server stopped.';
    case 'error':
      return 'The meeting ended because of an error.';
    default:
      return null;
  }
}

export function languageLabel(code: LanguageCode | null, languages?: readonly LanguageInfo[]): string {
  if (!code) return copy.transcript.unknownLanguage;
  return languageNames[code] ?? languages?.find((item) => item.code === code)?.nativeName ?? code.toUpperCase();
}

/** Friendly text for a failed speaker rename / merge (the server's own message is never shown raw). */
export function describeSpeakerError(error: ErrorInfo | null | undefined, status?: number): string {
  if (error?.code === 'CONNECTION_LOST' || status === 0) return copy.speakers.errorNetwork;
  if (status === 404 || error?.code === 'NOT_FOUND') return copy.speakers.errorGone;
  if (status === 409 || error?.code === 'INVALID_STATE') return copy.speakers.errorMerged;
  // The server refused the name itself (control / bidi characters, no visible character).
  if (error?.code === 'INVALID_MESSAGE') return copy.speakers.errorBadChars;
  return copy.speakers.errorGeneric;
}
