import { Button } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { copy } from '../../copy/copy';
import { describeError, type NoticeAction } from '../../copy/messages';
import type { Notice } from '../../state/session-store';
import './notices.css';

export interface NoticesProps {
  notices: readonly Notice[];
  /** Only actions with a handler get a button. */
  onAction?: Partial<Record<NoticeAction, () => void>>;
  onDismiss?: (code: Notice['code']) => void;
}

/** User-friendly banners for engine notices (permissions, connection, tab audio, services). */
export function Notices({ notices, onAction = {}, onDismiss }: NoticesProps) {
  if (notices.length === 0) return null;
  return (
    <div className="notices">
      {notices.map((notice) => {
        const text = describeError(notice.error, notice.fatal);
        const buttons = text.actions.filter((action) => onAction[action]);
        return (
          <div
            key={notice.code}
            className="notice"
            data-severity={text.severity}
            data-code={notice.code}
            role={text.severity === 'error' ? 'alert' : 'status'}
          >
            <Icon name={text.severity === 'info' ? 'info' : text.severity === 'error' ? 'circle-alert' : 'triangle-alert'} size={20} />
            <div className="notice__text">
              <strong>{text.title}</strong>
              <span>{text.body}</span>
              {buttons.length > 0 ? (
                <div className="notice__actions">
                  {buttons.map((action) => (
                    <Button key={action} variant="secondary" onClick={onAction[action]}>
                      {copy.actions[action]}
                    </Button>
                  ))}
                </div>
              ) : null}
            </div>
            {onDismiss && !notice.fatal ? (
              <button
                type="button"
                className="notice__dismiss"
                aria-label={copy.actions.dismiss(text.title)}
                onClick={() => onDismiss(notice.code)}
              >
                <Icon name="x" size={16} />
              </button>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
