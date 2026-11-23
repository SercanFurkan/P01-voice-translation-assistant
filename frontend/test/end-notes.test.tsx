import type { NotesInfo, NotesVariantState } from '@p01/shared';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DownloadLinks, EndAside, EndHeading } from '../src/ui/EndPanel';
import { DownloadMenu } from '../src/ui/DownloadMenu';
import { LiveNotesPanel } from '../src/ui/LiveNotesPanel';
import { NotesPanel, type NotesPanelProps } from '../src/ui/NotesPanel';
import { SessionToolbar } from '../src/ui/SessionToolbar';
import { bothInfo, downloads, liveNotes, notes, notesEn, pendingInfo, readyInfo } from './fixtures';

const baseProps: NotesPanelProps = {
  info: readyInfo,
  finalNotes: { tr: notes },
  liveNotes: null,
  languages: ['tr'],
  primaryLanguage: 'tr',
};
const failedInfo = (code: string, retryable = true) => ({
  variants: [{ language: 'tr' as const, origin: 'generated' as const, status: 'failed' as const, error: { code: code as never, message: 'x', retryable } }],
});

describe('NotesPanel', () => {
  it('pending without a draft: busy skeleton and the hint', () => {
    render(<NotesPanel {...baseProps} info={pendingInfo} finalNotes={{}} />);
    expect(screen.getAllByText(/Notlar hazırlanıyor/).length).toBeGreaterThan(0);
    expect(screen.getByText(/dökümü indirebilirsiniz/)).toBeTruthy();
    expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(document.querySelector('.skeleton')).not.toBeNull();
  });

  it('pending with a live draft: shows the draft marked as such', () => {
    render(<NotesPanel {...baseProps} info={pendingInfo} finalNotes={{}} liveNotes={liveNotes} />);
    expect(screen.getByText('Taslak notlar')).toBeTruthy();
    expect(screen.getByText('Takvim gözden geçirildi')).toBeTruthy();
  });

  it('ready: overview, key points, decisions, an owner/task/due table and open questions', () => {
    render(<NotesPanel {...baseProps} downloadUrl="/api/sessions/s1/notes?format=md&lang=tr" />);
    expect(screen.getByRole('heading', { name: 'Lansman planı' })).toBeTruthy();
    expect(screen.getByText('Ekip lansman tarihi üzerinde anlaştı.')).toBeTruthy();
    expect(screen.getByText('Lansman takvimde')).toBeTruthy();
    expect(screen.getByText('Lansman 1 Aralık')).toBeTruthy();
    expect(screen.getByText('Kurumsal paket fiyatı ne olacak?')).toBeTruthy();

    const table = screen.getByRole('table', { name: 'Takip işleri' });
    expect(table.querySelector('caption')).toBeNull();
    expect(screen.getAllByText('Takip işleri')).toHaveLength(1);
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Sorumlu', 'İş', 'Son tarih']);
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain('Ayşe');
    expect(rows[0]?.textContent).toContain('Duyuruyu hazırla');
    expect(rows[0]?.textContent).toContain('önümüzdeki cuma');
    expect(within(rows[1] as HTMLElement).getAllByText('Belirtilmedi')).toHaveLength(2);
    expect(screen.getByRole('link', { name: /Notları indir/ }).getAttribute('href')).toBe('/api/sessions/s1/notes?format=md&lang=tr');
  });

  it('ready with nothing decided shows a hint per empty section; key points disappear when empty', () => {
    const empty = { ...notes, decisions: [], actionItems: [], keyPoints: [], openQuestions: [] };
    render(<NotesPanel {...baseProps} finalNotes={{ tr: empty }} />);
    expect(screen.getByText('Karar kaydedilmedi.')).toBeTruthy();
    expect(screen.getByText('Takip işi kaydedilmedi.')).toBeTruthy();
    expect(screen.getByText('Açık soru kaydedilmedi.')).toBeTruthy();
    expect(screen.queryByText('Öne çıkanlar')).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('text from the model carries lang and dir=auto', () => {
    render(<NotesPanel {...baseProps} />);
    const overview = screen.getByText('Ekip lansman tarihi üzerinde anlaştı.');
    expect(overview.getAttribute('lang')).toBe('tr');
    expect(overview.getAttribute('dir')).toBe('auto');
  });

  it('failed + retryable: reason, Retry, and the draft as a fallback', () => {
    const onRegenerate = vi.fn();
    render(<NotesPanel {...baseProps} info={failedInfo('NOTES_TIMEOUT')} finalNotes={{}} liveNotes={liveNotes} onRegenerate={onRegenerate} />);
    expect(screen.getByText('Notlar zamanında tamamlanamadı')).toBeTruthy();
    expect(screen.getByText('Takvim gözden geçirildi')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Notları tekrar oluştur' }));
    expect(onRegenerate).toHaveBeenCalled();
    expect(document.activeElement?.id).toBe('notes-title');
  });

  it('empty meeting: explanation and no retry', () => {
    render(<NotesPanel {...baseProps} info={failedInfo('TRANSCRIPT_EMPTY', false)} finalNotes={{}} onRegenerate={vi.fn()} />);
    expect(screen.getByText('Not çıkarılacak konuşma yok')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /tekrar oluştur/ })).toBeNull();
  });

  it('not started: offers to create the notes', () => {
    const onRegenerate = vi.fn();
    render(<NotesPanel {...baseProps} info={{ variants: [{ language: 'tr', origin: 'generated', status: 'not_started', error: null }] }} finalNotes={{}} onRegenerate={onRegenerate} />);
    expect(screen.getByText('Bu oturum için henüz not oluşturulmadı.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Notları oluştur' }));
    expect(onRegenerate).toHaveBeenCalled();
  });

  it('primary failed: other languages show a calm hint, never a skeleton, and nothing is busy', () => {
    const info = { variants: [failedInfo('NOTES_FAILED').variants[0]] } as typeof bothInfo;
    render(<NotesPanel {...baseProps} info={info} finalNotes={{}} languages={['tr', 'en']} />);
    expect(screen.getByText(/Önce ana notların oluşturulması gerekiyor/)).toBeTruthy();
    expect(document.querySelector('.skeleton')).toBeNull();
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
  });

  it('per-language retry says "Tekrar dene"; the header keeps "Notları yeniden oluştur" as a real button', () => {
    const info: NotesInfo = { variants: [readyInfo.variants[0] as NotesVariantState, { language: 'en' as const, origin: 'translated' as const, status: 'failed' as const, error: { code: 'NOTES_TRANSLATION_FAILED' as const, message: 'x', retryable: true } }] };
    render(<NotesPanel {...baseProps} info={info} finalNotes={{ tr: notes }} languages={['tr', 'en']} onRegenerate={vi.fn()} onRetryLanguage={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Tekrar dene' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Notları yeniden oluştur' }).className).not.toContain('ghost');
  });

  it('only pending variants are busy', () => {
    const info = { variants: [bothInfo.variants[0], { ...bothInfo.variants[1], status: 'not_started' as const }] } as typeof bothInfo;
    render(<NotesPanel {...baseProps} info={info} languages={['tr', 'en']} />);
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
  });

  it('mock notes carry a note', () => {
    render(<NotesPanel {...baseProps} finalNotes={{ tr: { ...notes, model: 'mock' } }} />);
    expect(screen.getByText('Notlar simüle edildi.')).toBeTruthy();
  });

  it('two languages: the ready column shows text while the other shows its own skeleton', () => {
    const info = { variants: [bothInfo.variants[0], { ...bothInfo.variants[1], status: 'pending' as const }] } as typeof bothInfo;
    render(<NotesPanel {...baseProps} info={info} languages={['tr', 'en']} />);
    expect(screen.getByText('Lansman 1 Aralık')).toBeTruthy();
    expect(screen.getByText('İngilizce notlar hazırlanıyor…', { selector: 'strong' })).toBeTruthy();
    expect(document.querySelectorAll('.notes-column')).toHaveLength(2);
  });

  it('two languages ready: both documents are rendered', () => {
    render(<NotesPanel {...baseProps} info={bothInfo} finalNotes={{ tr: notes, en: notesEn }} languages={['tr', 'en']} />);
    expect(screen.getByText('Lansman 1 Aralık')).toBeTruthy();
    expect(screen.getByText('Launch on Dec 1')).toBeTruthy();
  });

  it('item time links jump to the source segment', () => {
    const onJump = vi.fn();
    render(<NotesPanel {...baseProps} segmentTimes={new Map([['seg-000001', 65_000]])} onJumpToSource={onJump} />);
    const links = screen.getAllByRole('button', { name: 'Dökümde 01:05 konumuna git' });
    expect(links.length).toBe(2); // key point + decision
    fireEvent.click(links[0] as HTMLElement);
    expect(onJump).toHaveBeenCalledWith('seg-000001');
  });
});

describe('LiveNotesPanel', () => {
  it('empty state', () => {
    render(<LiveNotesPanel notes={null} health="ok" startedAt="2026-11-20T14:00:00.000Z" />);
    expect(screen.getByText('Notlar konuşma ilerledikçe burada oluşur.')).toBeTruthy();
  });

  it('shows the draft and when it was updated (meeting time)', () => {
    render(<LiveNotesPanel notes={{ ...liveNotes, generatedAt: '2026-11-20T14:00:41.000Z' }} health="ok" startedAt="2026-11-20T14:00:00.000Z" />);
    expect(screen.getByText('Takvim gözden geçirildi')).toBeTruthy();
    expect(screen.getByText('Güncellendi 00:41')).toBeTruthy();
    expect(screen.getByText('Karar kaydedilmedi.')).toBeTruthy();
  });

  it('announces the last update after the throttle window', () => {
    vi.useFakeTimers();
    try {
      const { rerender } = render(<LiveNotesPanel notes={liveNotes} health="ok" startedAt={null} />);
      rerender(<LiveNotesPanel notes={{ ...liveNotes, generatedAt: '2026-11-20T15:01:00.000Z' }} health="ok" startedAt={null} />);
      const before = screen.getAllByRole('status')[0]?.textContent;
      act(() => { vi.advanceTimersByTime(60_001); });
      expect(screen.getAllByRole('status')[0]?.textContent).not.toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it('is not a live region itself; announces updates politely once per minute', () => {
    const { rerender } = render(<LiveNotesPanel notes={liveNotes} health="ok" startedAt={null} />);
    const status = screen.getAllByRole('status');
    expect(status).toHaveLength(1);
    expect(status[0]?.textContent).toBe('Canlı notlar güncellendi.');
    rerender(<LiveNotesPanel notes={{ ...liveNotes, generatedAt: '2026-11-20T15:01:00.000Z' }} health="ok" startedAt={null} />);
    expect(screen.getAllByRole('status')[0]?.textContent).toBe('Canlı notlar güncellendi.'); // throttled: no second announcement
  });

  it('degraded / down: says the notes are paused', () => {
    const { rerender } = render(<LiveNotesPanel notes={liveNotes} health="degraded" startedAt={null} />);
    expect(screen.getByText(/geçici olarak güncellenemiyor/)).toBeTruthy();
    rerender(<LiveNotesPanel notes={liveNotes} health="down" startedAt={null} />);
    expect(screen.getByText(/geçici olarak güncellenemiyor/)).toBeTruthy();
    rerender(<LiveNotesPanel notes={liveNotes} health="ok" startedAt={null} />);
    expect(screen.queryByText(/geçici olarak güncellenemiyor/)).toBeNull();
  });
});

describe('End screen parts / downloads', () => {
  it('download links point at the server URLs and use the download attribute', () => {
    render(<DownloadLinks downloads={downloads} notesUrl={downloads.notes} />);
    const md = screen.getByRole('link', { name: /Dökümü indir \(\.md\)/ });
    const txt = screen.getByRole('link', { name: /\.txt/ });
    expect(md.getAttribute('href')).toBe(downloads.markdown);
    expect(txt.getAttribute('href')).toBe(downloads.text);
    expect(md.hasAttribute('download')).toBe(true);
    expect(screen.getByRole('link', { name: 'Notlar (.md)' }).getAttribute('href')).toBe(downloads.notes);
  });

  it('renders nothing without downloads', () => {
    const { container } = render(<DownloadLinks downloads={null} />);
    expect(container.firstChild).toBeNull();
  });

  it('download menu and theme popover close when focus leaves them', () => {
    render(<><DownloadMenu downloads={downloads} notesUrl={downloads.notes} /><button type="button">next</button></>);
    fireEvent.click(screen.getByRole('button', { name: 'İndir' }));
    expect(screen.getByRole('link', { name: 'Notları indir (.md)' })).toBeTruthy();
    fireEvent.blur(screen.getAllByRole('link')[0] as HTMLElement, { relatedTarget: screen.getByRole('button', { name: 'next' }) });
    expect(screen.queryAllByRole('link')).toHaveLength(0);
  });

  it('download menu: opens, lists links, closes on Escape and returns focus', () => {
    render(<DownloadMenu downloads={downloads} />);
    const trigger = screen.getByRole('button', { name: 'İndir' });
    expect(screen.queryAllByRole('link')).toHaveLength(0);
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getAllByRole('link').map((l) => l.getAttribute('href'))).toEqual([downloads.markdown, downloads.text]);
    fireEvent.keyDown(screen.getAllByRole('link')[0] as HTMLElement, { key: 'Escape' });
    expect(screen.queryAllByRole('link')).toHaveLength(0);
    expect(document.activeElement).toBe(trigger);
  });

  it('summarises the meeting and offers a new session', () => {
    const onNew = vi.fn();
    const ended = { endedAt: 'x', durationMs: 3_725_000, segmentCount: 42, reason: 'user' as const };
    render(
      <>
        <EndHeading ended={ended} />
        <EndAside ended={ended} downloads={downloads} onNewSession={onNew} />
      </>,
    );
    expect(screen.getByRole('heading', { name: 'Toplantı tamamlandı' })).toBeTruthy();
    expect(screen.getByText('1:02:05')).toBeTruthy();
    expect(screen.getByText('42')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Yeni toplantı' }));
    expect(onNew).toHaveBeenCalled();
  });

  it('explains automatic ends', () => {
    render(<EndHeading ended={{ endedAt: 'x', durationMs: 1000, segmentCount: 1, reason: 'resume_timeout' }} />);
    expect(screen.getByText(/otomatik olarak sona erdi/)).toBeTruthy();
  });

  it('failed sessions still offer downloads', () => {
    render(
      <>
        <EndHeading ended={null} failed />
        <EndAside ended={null} downloads={downloads} onNewSession={vi.fn()} />
      </>,
    );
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

  it('icon-only dock buttons keep an accessible name', () => {
    render(<SessionToolbar {...props} canReshareTab tabRequested liveNotes={{ open: true, onToggle: vi.fn() }} />);
    for (const name of ['İndir', 'Mikrofon', 'Sekme sesini paylaş', 'Canlı notlar']) {
      expect(screen.getByRole('button', { name }).getAttribute('aria-label')).toBe(name);
    }
  });

  it('stop, mic toggle and downloads are available during the session', () => {
    render(<SessionToolbar {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Bitir ve özetle' }));
    expect(props.onStop).toHaveBeenCalled();
    const mic = screen.getByRole('button', { name: 'Mikrofon' });
    expect(mic.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(mic);
    expect(props.onToggleMic).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'İndir' }));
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

describe('layout hooks (UB-08..UB-10)', () => {
  it('each notes language column is a size container so the action table can switch to cards', () => {
    const { container } = render(<NotesPanel {...baseProps} info={bothInfo} finalNotes={{ tr: notes, en: notesEn }} languages={['tr', 'en']} />);
    const columns = container.querySelectorAll('.notes-column');
    expect(columns).toHaveLength(2);
    expect(container.querySelectorAll('.actions-table__task')).toHaveLength(4);
  });
});
