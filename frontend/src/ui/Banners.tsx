import type { Notice } from '../state/session-store';
import { describeError, type NoticeAction } from './messages';

export interface BannersProps {
  notices: readonly Notice[];
  /** Buttons are only rendered for actions that have a handler. */
  onAction?: Partial<Record<NoticeAction, () => void>>;
  onDismiss?: (code: Notice['code']) => void;
}

const ACTION_LABEL: Record<NoticeAction, string> = {
  retry: 'Try again',
  reshare: 'Share tab audio',
  'tab-only': 'Use tab audio only',
  'new-session': 'Start a new session',
};

export function Banners({ notices, onAction = {}, onDismiss }: BannersProps) {
  if (notices.length === 0) return null;
  return (
    <div className="banners">
      {notices.map((notice) => {
        const text = describeError(notice.error, notice.fatal);
        const buttons = text.actions.filter((a) => onAction[a]);
        return (
          <div
            key={notice.code}
            className={`banner banner--${text.severity}`}
            role={text.severity === 'error' ? 'alert' : 'status'}
            data-code={notice.code}
          >
            <div className="banner__text">
              <strong>{text.title}</strong>
              <span>{text.body}</span>
            </div>
            <div className="banner__actions">
              {buttons.map((a) => (
                <button key={a} type="button" className="btn" onClick={onAction[a]}>
                  {ACTION_LABEL[a]}
                </button>
              ))}
              {onDismiss && !notice.fatal && (
                <button
                  type="button"
                  className="btn btn--ghost"
                  aria-label={`Dismiss: ${text.title}`}
                  onClick={() => onDismiss(notice.code)}
                >
                  ✕
                </button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
