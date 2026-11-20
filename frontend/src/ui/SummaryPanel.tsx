import { useRef } from 'react';
import type { ErrorInfo, MeetingSummary, SummaryStatus } from '@p01/shared';
import { copy } from './copy';
import { Icon } from './Icon';
import { describeSummaryError } from './messages';

export interface SummaryPanelProps {
  status: SummaryStatus;
  summary: MeetingSummary | null;
  error: ErrorInfo | null;
  onRetry?: () => void;
  markdownUrl?: string | null;
}

export function SummaryPanel({ status, summary, error, onRetry, markdownUrl }: SummaryPanelProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  const ready = status === 'ready' && summary !== null;
  const pending = status === 'pending';
  const retry = onRetry && (() => {
    heading.current?.focus({ preventScroll: true });
    onRetry();
  });

  return (
    <>
      <p className="visually-hidden" role="status">
        {ready ? copy.summary.ready : pending ? copy.summary.pendingAnnouncement : status === 'failed' ? `${describeSummaryError(error).title}.` : ''}
      </p>
      <section className="panel summary" aria-labelledby="summary-title" aria-busy={pending}>
        <header className="summary__header">
          <h2 id="summary-title" tabIndex={-1} ref={heading}>{copy.summary.title}</h2>
          {ready && markdownUrl && (
            <a className="btn" href={markdownUrl} download><Icon name="download" />{copy.summary.download}</a>
          )}
        </header>
        {status === 'failed' ? (
          <SummaryFailure error={error} onRetry={retry} />
        ) : ready ? (
          <SummaryContent summary={summary} />
        ) : pending ? (
          <div className="summary__pending">
            <span className="spinner" aria-hidden="true" />
            <div>
              <p><strong>{copy.summary.pending}</strong></p>
              <p className="hint">{copy.summary.pendingHint}</p>
            </div>
          </div>
        ) : (
          <div className="summary__idle">
            <p className="hint">{copy.summary.notStarted}</p>
            {retry && <button type="button" className="btn" onClick={retry}>{copy.summary.create}</button>}
          </div>
        )}
      </section>
    </>
  );
}

function SummaryFailure({ error, onRetry }: { error: ErrorInfo | null; onRetry?: () => void }) {
  const message = describeSummaryError(error);
  const empty = error?.code === 'TRANSCRIPT_EMPTY';
  return (
    <div className={`banner banner--${empty ? 'info' : 'warning'}`}>
      <Icon name={empty ? 'info' : 'warning'} />
      <div className="banner__text">
        <strong>{message.title}</strong>
        <span>{message.body}</span>
        {message.retryable && onRetry && (
          <div className="banner__actions">
            <button type="button" className="btn" onClick={onRetry}>{copy.summary.retry}</button>
          </div>
        )}
      </div>
    </div>
  );
}

function SummaryContent({ summary }: { summary: MeetingSummary }) {
  return (
    <>
      <div className="summary__intro" lang={summary.language}>
        <h3 dir="auto">{summary.title}</h3>
        <p className="summary__overview" dir="auto">{summary.overview}</p>
      </div>

      <div className="summary__sections">
        {summary.keyPoints.length > 0 && (
          <section>
            <h3>{copy.summary.keyPoints}</h3>
            <ul lang={summary.language}>
              {summary.keyPoints.map((point, index) => <li key={index} dir="auto">{point}</li>)}
            </ul>
          </section>
        )}

        <section>
          <h3>{copy.summary.decisions}</h3>
          {summary.decisions.length === 0 ? (
            <p className="hint">{copy.summary.noDecisions}</p>
          ) : (
            <ul lang={summary.language}>
              {summary.decisions.map((decision, index) => <li key={index} dir="auto">{decision.text}</li>)}
            </ul>
          )}
        </section>
      </div>

      <section className="summary__actions">
        <h3 id="summary-actions-title">{copy.summary.actionItems}</h3>
        {summary.actionItems.length === 0 ? (
          <p className="hint">{copy.summary.noActions}</p>
        ) : (
          <div className="table-wrap">
            <table aria-labelledby="summary-actions-title">
              <thead>
                <tr>
                  <th scope="col">{copy.summary.owner}</th>
                  <th scope="col">{copy.summary.task}</th>
                  <th scope="col">{copy.summary.due}</th>
                </tr>
              </thead>
              <tbody>
                {summary.actionItems.map((item, index) => (
                  <tr key={index}>
                    <td>{item.owner ? <bdi lang={summary.language}>{item.owner}</bdi> : <span className="hint">{copy.summary.unassigned}</span>}</td>
                    <td lang={summary.language} dir="auto">{item.task}</td>
                    <td>{item.due ? <bdi lang={summary.language}>{item.due}</bdi> : <span className="hint">{copy.summary.noDue}</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {summary.model === 'mock' && <p className="summary__meta hint">{copy.summary.mock}</p>}
    </>
  );
}
