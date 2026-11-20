/**
 * User-facing texts per error code (docs/ARCHITECTURE.md §8). Keep wording calm and actionable.
 */
import type { ErrorCode, ErrorInfo, LanguageCode, LanguageInfo } from '@p01/shared';

export type Severity = 'info' | 'warning' | 'error';
export type NoticeAction = 'retry' | 'reshare' | 'tab-only' | 'new-session';

export interface NoticeText {
  severity: Severity;
  title: string;
  body: string;
  actions: NoticeAction[];
}

export function describeError(error: ErrorInfo, fatal = false): NoticeText {
  const t = (severity: Severity, title: string, body: string, actions: NoticeAction[] = []): NoticeText => ({
    severity,
    title,
    body,
    actions,
  });
  switch (error.code) {
    case 'AUDIO_PERMISSION_DENIED':
      return t(
        'error',
        'Microphone access is blocked',
        'Allow the microphone for this site: click the lock icon next to the address, open Site settings, set Microphone to Allow, then try again.',
        ['retry'],
      );
    case 'AUDIO_DEVICE_NOT_FOUND':
      return t(
        'error',
        'No microphone found',
        'Plug in or enable a microphone and try again, or continue with the meeting tab audio only.',
        ['retry', 'tab-only'],
      );
    case 'AUDIO_CAPTURE_FAILED':
      return t(
        'error',
        'Audio could not be captured',
        'Another app may be using the microphone. Close it and try again.',
        ['retry'],
      );
    case 'TAB_AUDIO_NOT_SHARED':
      return t(
        'warning',
        'The meeting audio is not being captured',
        'Only your microphone is used. To add the meeting, pick the Chrome tab and tick “Also share tab audio”.',
        ['reshare'],
      );
    case 'TAB_AUDIO_ENDED':
      return t('warning', 'Tab sharing stopped', 'Only your microphone is captured now.', ['reshare']);
    case 'BROWSER_UNSUPPORTED':
      return t(
        'info',
        'Tab audio needs Chrome or Edge',
        'This browser can use the microphone only. To translate a meeting tab, open this page in Chrome or Edge on a computer.',
      );
    case 'CONNECTION_LOST':
      return fatal
        ? t(
            'error',
            'Connection lost',
            'We could not reconnect. What was transcribed so far can still be downloaded.',
            ['new-session'],
          )
        : t('warning', 'Connection lost', 'Reconnecting… Your audio is buffered for a few seconds.');
    case 'SESSION_NOT_FOUND':
    case 'RESUME_REJECTED':
      return t(
        'error',
        'Session lost on the server',
        'The transcript up to the interruption is available to download below.',
        ['new-session'],
      );
    case 'SESSION_ENDED':
      return t('info', 'This session has already ended', 'Start a new session to continue.', ['new-session']);
    case 'SESSION_LIMIT_REACHED':
      return t('error', 'Too many meetings are running', 'Finish another session and try again.', ['retry']);
    case 'UNSUPPORTED_LANGUAGE':
      return t('error', 'Language not supported', 'Pick a different language pair and start again.', ['retry']);
    case 'UNSUPPORTED_PROTOCOL_VERSION':
    case 'INVALID_AUDIO_FORMAT':
      return t('error', 'The app and server do not match', 'Reload the page to get the latest version.');
    case 'STT_AUTH_FAILED':
      return t(
        'error',
        'Speech service key is invalid',
        'The speech service rejected the key. Check SONIOX_API_KEY in the server’s .env file. Your transcript so far can still be downloaded.',
      );
    case 'STT_QUOTA_EXCEEDED':
      return t(
        'error',
        'Speech service is out of credit',
        'Check the balance of your Soniox account. Your transcript so far can still be downloaded.',
      );
    case 'STT_UNAVAILABLE':
    case 'STT_STREAM_DROPPED':
    case 'STT_RATE_LIMITED':
      return t(
        'warning',
        'Speech recognition is having trouble',
        'Reconnecting to the speech service. Text may pause for a moment.',
      );
    case 'STT_BAD_REQUEST':
      return t('error', 'Speech service refused the request', error.message);
    case 'TRANSLATION_FAILED':
    case 'TRANSLATION_TIMEOUT':
    case 'TRANSLATION_RATE_LIMITED':
      return t(
        'warning',
        'Translation is slow or failing',
        'Originals are still shown. Failed lines have a retry link.',
      );
    case 'LLM_AUTH_FAILED':
      return t(
        'error',
        'Translation key is invalid',
        'Check ANTHROPIC_API_KEY in the server’s .env file. Transcription keeps working.',
      );
    case 'AUDIO_BUFFER_OVERFLOW':
      return t('warning', 'Some audio was skipped', 'The connection could not keep up, so a few seconds are missing.');
    case 'STORAGE_FAILED':
      return t('warning', 'Saving to disk failed', 'Download the transcript now so nothing is lost.');
    case 'INVALID_STATE':
    case 'NOT_FOUND':
      return t('warning', 'That did not work', error.message);
    default:
      return t(fatal ? 'error' : 'warning', 'Something went wrong', error.message);
  }
}

/** Inline text for a failed segment translation. */
export function describeTranslationFailure(error: ErrorInfo | undefined): { text: string; retryable: boolean } {
  if (error?.code === 'TRANSLATION_REFUSED') {
    return { text: '[translation not available for this segment]', retryable: false };
  }
  return { text: 'translation unavailable', retryable: error?.retryable !== false };
}

export interface SummaryErrorText {
  title: string;
  body: string;
  retryable: boolean;
}

export function describeSummaryError(error: ErrorInfo): SummaryErrorText {
  switch (error.code) {
    case 'TRANSCRIPT_EMPTY':
      return { title: 'Nothing was transcribed', body: 'There was no speech to summarize.', retryable: false };
    case 'SUMMARY_TIMEOUT':
      return {
        title: 'The summary took too long',
        body: 'Try again. The transcript download is not affected.',
        retryable: true,
      };
    case 'SUMMARY_REFUSED':
      return {
        title: 'A summary could not be written',
        body: 'The model declined to summarize this transcript. The transcript download is not affected.',
        retryable: false,
      };
    case 'LLM_AUTH_FAILED':
      return {
        title: 'Summary key is invalid',
        body: 'Check ANTHROPIC_API_KEY in the server’s .env file, then retry.',
        retryable: true,
      };
    default:
      return {
        title: 'The summary could not be created',
        body: 'The transcript download is not affected.',
        retryable: error.retryable,
      };
  }
}

export function endReasonText(
  reason: 'user' | 'resume_timeout' | 'max_duration' | 'server_shutdown' | 'error' | null,
): string | null {
  switch (reason) {
    case 'resume_timeout':
      return 'The connection was gone for too long, so the session was ended automatically.';
    case 'max_duration':
      return 'The session reached the maximum length and was ended automatically.';
    case 'server_shutdown':
      return 'The server was stopped. The transcript was saved.';
    case 'error':
      return 'The session ended because of an error. The transcript was saved.';
    default:
      return null;
  }
}

export function languageLabel(code: LanguageCode | null, languages: readonly LanguageInfo[] | undefined): string {
  if (!code) return '??';
  return languages?.find((l) => l.code === code)?.nativeName ?? code.toUpperCase();
}

export type { ErrorCode };
