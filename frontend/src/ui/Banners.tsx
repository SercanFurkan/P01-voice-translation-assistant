import type { Notice } from '../state/session-store';
import { copy } from './copy';
import { Icon } from './Icon';
import { describeError, type NoticeAction } from './messages';

export interface BannersProps {
  notices: readonly Notice[];
  onAction?: Partial<Record<NoticeAction, () => void>>;
  onDismiss?: (code: Notice['code']) => void;
}

export function Banners({ notices, onAction = {}, onDismiss }: BannersProps) {
  if (notices.length === 0) return null;
  return (
    <div className="banners callouts">
      {notices.map((notice) => {
        const text = describeError(notice.error, notice.fatal);
        const buttons = text.actions.filter((action) => onAction[action]);
        return (
          <div
            key={notice.code}
            className={`banner callout banner--${text.severity}`}
            role={text.severity === 'error' ? 'alert' : 'status'}
            data-code={notice.code}
          >
            <Icon name={text.severity === 'info' ? 'info' : 'warning'} />
            <div className="banner__text">
              <strong>{text.title}</strong>
              <span>{text.body}</span>
              {buttons.length > 0 && (
                <div className="banner__actions">
                  {buttons.map((action) => (
                    <button key={action} type="button" className="btn" onClick={onAction[action]}>
                      {copy.actions[action]}
                    </button>
                  ))}
                </div>
              )}
            </div>
            {onDismiss && !notice.fatal && (
              <button
                type="button"
                className="btn btn--ghost btn--icon"
                aria-label={copy.actions.dismiss(text.title)}
                onClick={() => onDismiss(notice.code)}
              >
                <Icon name="close" />
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
