import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { TranscriptPartial } from '@p01/shared';
import { LANGUAGES } from '@p01/shared';
import { TranscriptView, type TranscriptViewProps } from '../src/ui/TranscriptView';
import { segment } from './fixtures';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const base: TranscriptViewProps = { segments: [], partial: null, draft: null, gaps: [], languages: LANGUAGES };

const done = (text: string) => ({ status: 'done' as const, language: 'en' as const, text });

describe('TranscriptView', () => {
  it('shows a hint while empty', () => {
    render(<TranscriptView {...base} />);
    expect(screen.getByText(/İlk cümle yazıya döküldüğünde/)).toBeTruthy();
  });

  it('pairs original and translation in one segment, with language tags and timestamp', () => {
    render(
      <TranscriptView
        {...base}
        segments={[segment(2, { text: 'Merhaba herkese', startMs: 65_000, translation: done('Hello everyone') })]}
      />,
    );
    const item = document.querySelector('.segment') as HTMLElement;
    const original = item.querySelector('.original') as HTMLElement;
    const translation = item.querySelector('.translation') as HTMLElement;
    expect(original.textContent).toBe('Merhaba herkese');
    expect(original.getAttribute('lang')).toBe('tr');
    expect(translation.textContent).toContain('Hello everyone');
    expect(translation.getAttribute('lang')).toBe('en');
    // DOM order: original before translation
    expect(original.compareDocumentPosition(translation) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(item.querySelector('time')?.textContent).toBe('01:05');
    expect(within(item).getAllByText('TR').length).toBeGreaterThan(0);
    expect(within(item).getAllByText('EN').length).toBeGreaterThan(0);
  });

  it('partial text has a draft label and finals do not', () => {
    const partial: TranscriptPartial = { segmentId: 'seg-000009', revision: 1, text: 'yarım cümle', language: 'tr', startMs: 0 };
    render(<TranscriptView {...base} segments={[segment(0)]} partial={partial} />);
    const items = document.querySelectorAll('.segment');
    expect(items).toHaveLength(2);
    expect(items[0]?.classList.contains('segment--partial')).toBe(false);
    expect(items[1]?.classList.contains('segment--partial')).toBe(true);
    expect(items[1]?.textContent).toContain('yarım cümle');
  });

  it('pending translation shows a placeholder, streaming one is marked', () => {
    render(
      <TranscriptView
        {...base}
        segments={[
          segment(0),
          segment(1, { translation: { status: 'streaming', language: 'en', text: 'Hel' } }),
        ]}
      />,
    );
    expect(screen.getByText('Çevriliyor…')).toBeTruthy();
    const streaming = screen.getByText('Hel').closest('.segment__cell');
    expect(streaming?.textContent).toContain('Taslak');
  });

  it('skipped translations explain why the original is shown without a translation', () => {
    render(<TranscriptView {...base} segments={[segment(0, { translation: { status: 'skipped', language: 'en', text: null } })]} />);
    expect(screen.getByText('Zaten hedef dilde')).toBeTruthy();
  });

  it('failed translation: original stays, muted text, retry link calls back', () => {
    const onRetry = vi.fn();
    render(
      <TranscriptView
        {...base}
        onRetryTranslation={onRetry}
        segments={[
          segment(0, {
            text: 'Orijinal metin',
            translation: {
              status: 'failed',
              language: 'en',
              text: null,
              error: { code: 'TRANSLATION_TIMEOUT', message: 'x', retryable: true },
            },
          }),
        ]}
      />,
    );
    expect(screen.getByText('Orijinal metin')).toBeTruthy();
    expect(screen.getByText('Çeviri kullanılamıyor')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Tekrar dene' }));
    expect(onRetry).toHaveBeenCalledWith('seg-000001');
  });

  it('refused translations have no retry link', () => {
    render(
      <TranscriptView
        {...base}
        onRetryTranslation={vi.fn()}
        segments={[
          segment(0, {
            translation: {
              status: 'failed',
              language: 'en',
              text: null,
              error: { code: 'TRANSLATION_REFUSED', message: 'x', retryable: false },
            },
          }),
        ]}
      />,
    );
    expect(screen.getByText('Bu bölüm için çeviri oluşturulamadı')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Tekrar dene' })).toBeNull();
  });

  it('shows the draft translation beside the open partial', () => {
    const partial: TranscriptPartial = { segmentId: 'seg-000001', revision: 2, text: 'Merhaba', language: 'tr', startMs: 0 };
    render(
      <TranscriptView
        {...base}
        partial={partial}
        draft={{ segmentId: 'seg-000001', revision: 2, language: 'en', text: 'Hello (draft)' }}
      />,
    );
    expect(document.querySelector('.translation--draft')?.textContent).toContain('Hello (draft)');
  });

  it('renders audio-gap markers at the right place', () => {
    render(
      <TranscriptView
        {...base}
        segments={[segment(0), segment(1)]}
        gaps={[{ id: 'gap-1', afterSegmentId: 'seg-000001', durationMs: 12_000 }]}
      />,
    );
    const gap = screen.getByRole('separator', { name: /Ses kesintisi/ });
    expect(gap.textContent).toContain('Yaklaşık 12 sn');
    const first = document.querySelector('[data-segment-id="seg-000001"]') as HTMLElement;
    expect(first.nextElementSibling).toBe(gap.closest('li'));
  });

  it('exposes a keyboard-focusable log region', () => {
    render(<TranscriptView {...base} />);
    const log = screen.getByRole('log', { name: 'Canlı döküm' });
    expect(log.getAttribute('tabindex')).toBe('0');
    expect(log.getAttribute('aria-live')).toBe('off');
  });
});

describe('TranscriptView auto-scroll', () => {
  function mockLayout(el: HTMLElement, layout: { scrollHeight: number; clientHeight: number; scrollTop: number }) {
    Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => layout.scrollHeight });
    Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => layout.clientHeight });
    Object.defineProperty(el, 'scrollTop', {
      configurable: true,
      get: () => layout.scrollTop,
      set: (v: number) => {
        layout.scrollTop = v;
      },
    });
    return layout;
  }

  it('follows new text while at the bottom', () => {
    const { rerender } = render(<TranscriptView {...base} segments={[segment(0)]} />);
    const log = screen.getByRole('log');
    const layout = mockLayout(log, { scrollHeight: 1000, clientHeight: 300, scrollTop: 700 });
    layout.scrollHeight = 1400;
    rerender(<TranscriptView {...base} segments={[segment(0), segment(1)]} />);
    expect(layout.scrollTop).toBe(1400);
    expect(screen.queryByRole('button', { name: /En yeni satıra git/ })).toBeNull();
  });

  it('stops following when the reader scrolls up and offers "Jump to live"', () => {
    const { rerender } = render(<TranscriptView {...base} segments={[segment(0)]} />);
    const log = screen.getByRole('log');
    const layout = mockLayout(log, { scrollHeight: 1000, clientHeight: 300, scrollTop: 700 });

    layout.scrollTop = 100; // reader scrolls up
    fireEvent.scroll(log);
    const jump = screen.getByRole('button', { name: /En yeni satıra git/ });

    layout.scrollHeight = 1400;
    rerender(<TranscriptView {...base} segments={[segment(0), segment(1)]} />);
    expect(layout.scrollTop).toBe(100); // not yanked away

    fireEvent.click(jump);
    expect(document.activeElement).toBe(log);
    expect(layout.scrollTop).toBe(1400);
    expect(screen.queryByRole('button', { name: /En yeni satıra git/ })).toBeNull();

    layout.scrollHeight = 1800; // following again
    rerender(<TranscriptView {...base} segments={[segment(0), segment(1), segment(2)]} />);
    expect(layout.scrollTop).toBe(1800);
  });

  it('re-pins to the end when the scroller is resized while following (UB-07)', () => {
    const callbacks: Array<() => void> = [];
    const observed: Element[] = [];
    const disconnect = vi.fn();
    class FakeResizeObserver {
      constructor(callback: () => void) { callbacks.push(callback); }
      observe(el: Element) { observed.push(el); }
      unobserve() {}
      disconnect = disconnect;
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    try {
      const { rerender } = render(<TranscriptView {...base} segments={[segment(0)]} />);
      const log = screen.getByRole('log');
      expect(observed).toContain(log);
      const layout = mockLayout(log, { scrollHeight: 1000, clientHeight: 300, scrollTop: 700 });

      // A banner appears above: the scroller gets shorter, so the old scrollTop no longer reaches the end.
      layout.clientHeight = 240;
      callbacks.forEach((cb) => cb());
      expect(layout.scrollTop).toBe(1000);

      // Not while the reader has scrolled up.
      layout.scrollTop = 100;
      fireEvent.scroll(log);
      layout.clientHeight = 300;
      callbacks.forEach((cb) => cb());
      expect(layout.scrollTop).toBe(100);

      // The finished transcript is not followed any more.
      rerender(<TranscriptView {...base} segments={[segment(0)]} mode="finished" />);
      expect(disconnect).toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('live layout CSS: the transcript fills the viewport-high session and clears the dock (UB-07)', () => {
    // Read from disk: vitest stubs CSS imports (even ?raw) to an empty string.
    const css = readFileSync(resolve(__dirname, '../src/ui/styles.css'), 'utf8').replace(/\s+/g, ' ');
    // The session reaches the viewport bottom regardless of heading/banner height ...
    expect(css).toMatch(/\.live-session \{[^}]*flex-direction: column;[^}]*min-height: calc\(100dvh - var\(--appbar-h\)/);
    expect(css).toMatch(/\.live-session > \.transcript-wrap \{[^}]*flex: 1 1 0;/);
    expect(css).toMatch(/\.live-session \.transcript \{[^}]*height: auto;/);
    // ... no fixed "100dvh - N rem" guess on the scroller itself ...
    expect(css).not.toMatch(/\.transcript \{[^}]*height: calc\(100dvh/);
    // ... and its bottom padding is larger than the dock footprint (1rem offset + measured dock height + safe area).
    expect(css).toMatch(/\.transcript \{[^}]*padding-bottom: calc\(var\(--dock-block, var\(--dock-h\)\) \+ 2\.5rem \+ env\(safe-area-inset-bottom\)\);/);
    expect(css).toMatch(/\.jump-live \{[^}]*inset-block-end: calc\(var\(--dock-block, var\(--dock-h\)\) \+ 2rem/);
    expect(css).toMatch(/\.dock-wrap \{[^}]*inset-block-end: calc\(1rem \+ env\(safe-area-inset-bottom\)\);/);
  });

  it('hides the jump button once the reader returns to the bottom', () => {
    render(<TranscriptView {...base} segments={[segment(0)]} />);
    const log = screen.getByRole('log');
    const layout = mockLayout(log, { scrollHeight: 1000, clientHeight: 300, scrollTop: 100 });
    fireEvent.scroll(log);
    expect(screen.queryByRole('button', { name: /En yeni satıra git/ })).not.toBeNull();
    layout.scrollTop = 690; // within 48 px of the end
    fireEvent.scroll(log);
    expect(screen.queryByRole('button', { name: /En yeni satıra git/ })).toBeNull();
  });
});
