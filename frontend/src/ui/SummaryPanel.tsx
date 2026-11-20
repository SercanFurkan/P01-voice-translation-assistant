import type { ErrorInfo, MeetingSummary, SummaryStatus } from '@p01/shared';
import { describeSummaryError } from './messages';

export interface SummaryPanelProps {
  status: SummaryStatus;
  summary: MeetingSummary | null;
  error: ErrorInfo | null;
  onRetry?: () => void;
  /** Download link for the summary as Markdown. */
  markdownUrl?: string | null;
}

export function SummaryPanel({ status, summary, error, onRetry, markdownUrl }: SummaryPanelProps) {
  if (status === 'failed' && error) {
    const text = describeSummaryError(error);
    return (
      <section className="panel summary" aria-labelledby="summary-title">
        <h2 id="summary-title">Summary</h2>
        <div className={`banner banner--${error.code === 'TRANSCRIPT_EMPTY' ? 'info' : 'warning'}`} role="status">
          <div className="banner__text">
            <strong>{text.title}</strong>
            <span>{text.body}</span>
          </div>
          {text.retryable && onRetry && (
            <button type="button" className="btn" onClick={onRetry}>
              Retry summary
            </button>
          )}
        </div>
      </section>
    );
  }

  if (status === 'ready' && summary) {
    return (
      <section className="panel summary" aria-labelledby="summary-title">
        <h2 id="summary-title">Summary: {summary.title}</h2>
        <p className="summary__overview">{summary.overview}</p>

        {summary.keyPoints.length > 0 && (
          <>
            <h3>Key points</h3>
            <ul>
              {summary.keyPoints.map((k, i) => (
                <li key={i}>{k}</li>
              ))}
            </ul>
          </>
        )}

        <h3>Decisions</h3>
        {summary.decisions.length === 0 ? (
          <p className="muted">No decisions were recorded.</p>
        ) : (
          <ul>
            {summary.decisions.map((d, i) => (
              <li key={i}>{d.text}</li>
            ))}
          </ul>
        )}

        <h3>Action items</h3>
        {summary.actionItems.length === 0 ? (
          <p className="muted">No action items were recorded.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">Owner</th>
                  <th scope="col">Task</th>
                  <th scope="col">Due</th>
                </tr>
              </thead>
              <tbody>
                {summary.actionItems.map((a, i) => (
                  <tr key={i}>
                    <td>{a.owner ?? <span className="muted">Unassigned</span>}</td>
                    <td>{a.task}</td>
                    <td>{a.due ?? <span className="muted">No date</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <p className="muted summary__meta">
          Written by {summary.model === 'mock' ? 'the mock summarizer' : summary.model}.
          {markdownUrl && (
            <>
              {' '}
              <a href={markdownUrl} download>
                Download summary (.md)
              </a>
            </>
          )}
        </p>
      </section>
    );
  }

  return (
    <section className="panel summary" aria-labelledby="summary-title" aria-busy="true">
      <h2 id="summary-title">Summary</h2>
      <p role="status" className="muted">
        <span className="spinner" aria-hidden="true" /> Writing the summary… this usually takes a few seconds.
      </p>
    </section>
  );
}
