import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DownloadLinks, EndPanel } from '../src/ui/EndPanel';
import { SessionToolbar } from '../src/ui/SessionToolbar';
import { SummaryPanel } from '../src/ui/SummaryPanel';
import { downloads, summary } from './fixtures';

describe('SummaryPanel', () => {
  it('pending: busy indicator', () => {
    render(<SummaryPanel status="pending" summary={null} error={null} />);
    expect(screen.getByText(/Writing the summary/)).toBeTruthy();
    expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();
  });

  it('ready: overview, decisions, and an owner/task/due table', () => {
    render(<SummaryPanel status="ready" summary={summary} error={null} markdownUrl="/api/sessions/s1/summary?format=md" />);
    expect(screen.getByRole('heading', { name: /Launch planning/ })).toBeTruthy();
    expect(screen.getByText('The team agreed on the launch date.')).toBeTruthy();
    expect(screen.getByText('Launch on Dec 1')).toBeTruthy();

    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Owner', 'Task', 'Due']);
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain('Ayşe');
    expect(rows[0]?.textContent).toContain('Prepare the announcement');
    expect(rows[0]?.textContent).toContain('next Friday');
    expect(rows[1]?.textContent).toContain('Unassigned');
    expect(rows[1]?.textContent).toContain('No date');
    const link = screen.getByRole('link', { name: /Download summary/ });
    expect(link.getAttribute('href')).toBe('/api/sessions/s1/summary?format=md');
  });

  it('ready with nothing decided', () => {
    render(<SummaryPanel status="ready" summary={{ ...summary, decisions: [], actionItems: [], keyPoints: [] }} error={null} />);
    expect(screen.getByText('No decisions were recorded.')).toBeTruthy();
    expect(screen.getByText('No action items were recorded.')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('failed + retryable: shows the reason and a Retry button', () => {
    const onRetry = vi.fn();
    render(
      <SummaryPanel
        status="failed"
        summary={null}
        error={{ code: 'SUMMARY_TIMEOUT', message: 'x', retryable: true }}
        onRetry={onRetry}
      />,
    );
    expect(screen.getByText('The summary took too long')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry summary' }));
    expect(onRetry).toHaveBeenCalled();
  });

  it('empty meeting: "Nothing was transcribed" and no retry', () => {
    render(
      <SummaryPanel
        status="failed"
        summary={null}
        error={{ code: 'TRANSCRIPT_EMPTY', message: 'x', retryable: false }}
        onRetry={vi.fn()}
      />,
    );
    expect(screen.getByText('Nothing was transcribed')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('EndPanel / downloads', () => {
  it('download links point at the server URLs and use the download attribute', () => {
    render(<DownloadLinks downloads={downloads} />);
    const md = screen.getByRole('link', { name: /\.md/ });
    const txt = screen.getByRole('link', { name: /\.txt/ });
    expect(md.getAttribute('href')).toBe(downloads.markdown);
    expect(txt.getAttribute('href')).toBe(downloads.text);
    expect(md.hasAttribute('download')).toBe(true);
  });

  it('renders nothing without downloads', () => {
    const { container } = render(<DownloadLinks downloads={null} />);
    expect(container.firstChild).toBeNull();
  });

  it('summarises the meeting and offers a new session', () => {
    const onNew = vi.fn();
    render(
      <EndPanel
        ended={{ endedAt: 'x', durationMs: 3_725_000, segmentCount: 42, reason: 'user' }}
        downloads={downloads}
        onNewSession={onNew}
      />,
    );
    expect(screen.getByRole('heading', { name: 'Meeting ended' })).toBeTruthy();
    expect(screen.getByText(/1:02:05 long · 42 sentences/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Start a new session' }));
    expect(onNew).toHaveBeenCalled();
  });

  it('explains automatic ends', () => {
    render(
      <EndPanel
        ended={{ endedAt: 'x', durationMs: 1000, segmentCount: 1, reason: 'resume_timeout' }}
        downloads={downloads}
        onNewSession={vi.fn()}
      />,
    );
    expect(screen.getByText(/ended automatically/)).toBeTruthy();
  });

  it('failed sessions still offer downloads', () => {
    render(<EndPanel ended={null} downloads={downloads} failed onNewSession={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'The session stopped' })).toBeTruthy();
    expect(screen.getAllByRole('link')).toHaveLength(2);
  });
});

describe('SessionToolbar', () => {
  const props = {
    stopping: false,
    micAvailable: true,
    micMuted: false,
    canReshareTab: false,
    downloads,
    audioLevel: 0,
    onStop: vi.fn(),
    onToggleMic: vi.fn(),
    onReshareTab: vi.fn(),
  };

  it('stop, mic toggle and downloads are available during the session', () => {
    render(<SessionToolbar {...props} />);
    fireEvent.click(screen.getByRole('button', { name: /Stop and summarize/ }));
    expect(props.onStop).toHaveBeenCalled();
    const mic = screen.getByRole('button', { name: /Microphone is on/ });
    expect(mic.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(mic);
    expect(props.onToggleMic).toHaveBeenCalled();
    expect(screen.getAllByRole('link')).toHaveLength(2);
  });

  it('muted state and stopping state', () => {
    render(<SessionToolbar {...props} micMuted stopping />);
    expect(screen.getByRole('button', { name: /Microphone is off/ }).getAttribute('aria-pressed')).toBe('true');
    expect((screen.getByRole('button', { name: 'Stopping…' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows the re-share button only when tab audio is missing', () => {
    const { rerender } = render(<SessionToolbar {...props} />);
    expect(screen.queryByRole('button', { name: 'Share tab audio' })).toBeNull();
    rerender(<SessionToolbar {...props} canReshareTab />);
    fireEvent.click(screen.getByRole('button', { name: 'Share tab audio' }));
    expect(props.onReshareTab).toHaveBeenCalled();
  });

  it('hides the mic button when the mic is not captured', () => {
    render(<SessionToolbar {...props} micAvailable={false} />);
    expect(screen.queryByRole('button', { name: /Microphone/ })).toBeNull();
  });

  it('level indicator has a text alternative', () => {
    const { rerender } = render(<SessionToolbar {...props} audioLevel={0} />);
    expect(screen.getByRole('img', { name: 'No sound detected right now' })).toBeTruthy();
    rerender(<SessionToolbar {...props} audioLevel={0.4} />);
    expect(screen.getByRole('img', { name: 'Audio is being captured' })).toBeTruthy();
  });
});
