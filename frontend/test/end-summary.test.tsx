import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DownloadLinks, EndPanel } from '../src/ui/EndPanel';
import { SessionToolbar } from '../src/ui/SessionToolbar';
import { SummaryPanel } from '../src/ui/SummaryPanel';
import { downloads, summary } from './fixtures';

describe('SummaryPanel', () => {
  it('pending: busy indicator', () => {
    render(<SummaryPanel status="pending" summary={null} error={null} />);
    expect(screen.getByText(/Özet hazırlanıyor/)).toBeTruthy();
    expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();
  });

  it('ready: overview, decisions, and an owner/task/due table', () => {
    render(<SummaryPanel status="ready" summary={summary} error={null} markdownUrl="/api/sessions/s1/summary?format=md" />);
    expect(screen.getByRole('heading', { name: /Launch planning/ })).toBeTruthy();
    expect(screen.getByText('The team agreed on the launch date.')).toBeTruthy();
    expect(screen.getByText('Launch on Dec 1')).toBeTruthy();

    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Sorumlu', 'İş', 'Son tarih']);
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain('Ayşe');
    expect(rows[0]?.textContent).toContain('Prepare the announcement');
    expect(rows[0]?.textContent).toContain('next Friday');
    expect(within(rows[1] as HTMLElement).getAllByText('Belirtilmedi')).toHaveLength(2);
    const link = screen.getByRole('link', { name: /Özeti indir/ });
    expect(link.getAttribute('href')).toBe('/api/sessions/s1/summary?format=md');
  });

  it('ready with nothing decided', () => {
    render(<SummaryPanel status="ready" summary={{ ...summary, decisions: [], actionItems: [], keyPoints: [] }} error={null} />);
    expect(screen.getByText('Karar kaydedilmedi.')).toBeTruthy();
    expect(screen.getByText('Takip işi kaydedilmedi.')).toBeTruthy();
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
    expect(screen.getByText('Özet zamanında tamamlanamadı')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Özeti tekrar oluştur' }));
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
    expect(screen.getByText('Özetlenecek konuşma yok')).toBeTruthy();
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
    expect(screen.getByRole('heading', { name: 'Toplantı tamamlandı' })).toBeTruthy();
    expect(screen.getByText('1:02:05')).toBeTruthy();
    expect(screen.getByText('42')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Yeni toplantı' }));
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
    expect(screen.getByText(/otomatik olarak sona erdi/)).toBeTruthy();
  });

  it('failed sessions still offer downloads', () => {
    render(<EndPanel ended={null} downloads={downloads} failed onNewSession={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'Toplantı kesintiye uğradı' })).toBeTruthy();
    expect(screen.getAllByRole('link')).toHaveLength(2);
  });
});

describe('SessionToolbar', () => {
  const props = {
    stage: 'live' as const,
    tabActive: false,
    tabRequested: false,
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
    fireEvent.click(screen.getByRole('button', { name: 'Bitir ve özetle' }));
    expect(props.onStop).toHaveBeenCalled();
    const mic = screen.getByRole('button', { name: 'Mikrofon' });
    expect(mic.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(mic);
    expect(props.onToggleMic).toHaveBeenCalled();
    expect(screen.getAllByRole('link')).toHaveLength(2);
  });

  it('muted state and stopping state', () => {
    const { rerender } = render(<SessionToolbar {...props} micMuted />);
    expect(screen.getByRole('button', { name: 'Mikrofon' }).getAttribute('aria-pressed')).toBe('false');
    rerender(<SessionToolbar {...props} stage="ending" />);
    expect(screen.queryByRole('button', { name: 'Mikrofon' })).toBeNull();
    expect((screen.getByRole('button', { name: 'Bitiriliyor…' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows the re-share button only when tab audio is missing', () => {
    const { rerender } = render(<SessionToolbar {...props} />);
    expect(screen.queryByRole('button', { name: 'Sekme sesini paylaş' })).toBeNull();
    rerender(<SessionToolbar {...props} canReshareTab />);
    fireEvent.click(screen.getByRole('button', { name: 'Sekme sesini paylaş' }));
    expect(props.onReshareTab).toHaveBeenCalled();
  });

  it('hides the mic button when the mic is not captured', () => {
    render(<SessionToolbar {...props} micAvailable={false} />);
    expect(screen.queryByRole('button', { name: /Mikrofon/ })).toBeNull();
  });

  it('level indicator has a text alternative', () => {
    const { rerender } = render(<SessionToolbar {...props} audioLevel={0} />);
    expect(screen.getByRole('img', { name: 'Şu anda ses algılanmıyor' })).toBeTruthy();
    rerender(<SessionToolbar {...props} audioLevel={0.4} />);
    expect(screen.getByRole('img', { name: 'Ses alınıyor' })).toBeTruthy();
  });
});
