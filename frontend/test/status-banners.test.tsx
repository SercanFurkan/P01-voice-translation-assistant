import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ErrorCode, ErrorInfo } from '@p01/shared';
import { ERROR_CODES } from '@p01/shared';
import { Banners } from '../src/ui/Banners';
import { describeError, describeSummaryError, describeTranslationFailure } from '../src/ui/messages';
import { FontSizeControl } from '../src/ui/FontSizeControl';
import { ServiceModeBadge, StatusBar, mockServiceNames } from '../src/ui/StatusBar';
import { mockServices, services } from './fixtures';

const info = (code: ErrorCode, retryable = true): ErrorInfo => ({ code, message: `server says ${code}`, retryable });

describe('StatusBar', () => {
  it('renders the three pills with readable text', () => {
    render(<StatusBar connection="connected" stt="connected" translation="ok" />);
    const text = screen.getByLabelText('Oturum durumu').textContent ?? '';
    expect(text).toContain('Bağlantı: Bağlı');
    expect(text).toContain('Konuşma tanıma: Dinliyor');
    expect(text).toContain('Çeviri: Hazır');

  });

  it('shows reconnecting / degraded states', () => {
    render(<StatusBar connection="reconnecting" stt="reconnecting" translation="degraded" />);
    const text = screen.getByLabelText('Oturum durumu').textContent ?? '';
    expect(text).toContain('Yeniden bağlanıyor…');
    expect(text).toContain('Çeviri: Yavaş');
    expect(document.querySelectorAll('.pill--warn')).toHaveLength(3);
  });

  it('shows red pills for down services', () => {
    render(<StatusBar connection="closed" stt="down" translation="down" />);
    expect(document.querySelectorAll('.pill--bad')).toHaveLength(3);
  });

  it('shows the MOCK badge and says what is simulated', () => {
    render(<ServiceModeBadge services={mockServices} />);
    const badge = screen.getByText('Deneme modu');
    expect(badge.getAttribute('title')).toMatch(/Konuşma tanıma, Çeviri, Toplantı özeti/);
  });

  it('mockServiceNames lists only mock services', () => {
    expect(mockServiceNames({ ...services, translator: { model: 'mock', mode: 'mock' } })).toEqual(['Çeviri']);
    expect(mockServiceNames(null)).toEqual([]);
  });

  it('puts the last pipeline latency in a tooltip', () => {
    render(<StatusBar connection="connected" stt="connected" translation="ok" pipelineMs={1800} />);
    expect(document.querySelector('[title*="1,8 sn"]')).not.toBeNull();
  });

  it('shows placeholders before the first status message', () => {
    render(<StatusBar connection="connecting" stt={null} translation={null} />);
    expect(screen.getByLabelText('Oturum durumu').textContent).toContain('Konuşma tanıma: Bekleniyor');
  });
});

describe('describeError', () => {
  it('has a title and body for every error code', () => {
    for (const code of ERROR_CODES) {
      for (const fatal of [false, true]) {
        const t = describeError(info(code), fatal);
        expect(t.title.length).toBeGreaterThan(2);
        expect(t.body.length).toBeGreaterThan(2);
      }
    }
  });

  it('uses the §8 wording for the key cases', () => {
    expect(describeError(info('AUDIO_PERMISSION_DENIED')).body).toMatch(/site ayarlarından/);
    expect(describeError(info('TAB_AUDIO_NOT_SHARED')).body).toMatch(/sekme sesini paylaşma/);
    expect(describeError(info('STT_AUTH_FAILED')).body).toMatch(/hizmetinin erişim/);
    expect(describeError(info('LLM_AUTH_FAILED')).body).toMatch(/hizmetinin erişim/);
    expect(describeError(info('STORAGE_FAILED')).body).toMatch(/dökümü indirin/);
    expect(describeError(info('AUDIO_BUFFER_OVERFLOW')).title).toBe('Sesin bir kısmı atlandı');
    expect(describeError(info('BROWSER_UNSUPPORTED')).severity).toBe('info');
    expect(describeError(info('SESSION_NOT_FOUND')).actions).toContain('new-session');
  });

  it('distinguishes reconnecting from a lost connection', () => {
    expect(describeError(info('CONNECTION_LOST'), false).severity).toBe('warning');
    expect(describeError(info('CONNECTION_LOST'), true).severity).toBe('error');
  });

  it('inline translation failures', () => {
    expect(describeTranslationFailure(info('TRANSLATION_TIMEOUT'))).toEqual({
      text: 'Çeviri kullanılamıyor',
      retryable: true,
    });
    expect(describeTranslationFailure(info('TRANSLATION_REFUSED', false))).toEqual({
      text: 'Bu bölüm için çeviri oluşturulamadı',
      retryable: false,
    });
  });

  it('summary errors', () => {
    expect(describeSummaryError(info('TRANSCRIPT_EMPTY', false))).toMatchObject({
      title: 'Özetlenecek konuşma yok',
      retryable: false,
    });
    expect(describeSummaryError(info('SUMMARY_TIMEOUT')).retryable).toBe(true);
    expect(describeSummaryError(info('SUMMARY_REFUSED', false)).retryable).toBe(false);
  });
});

describe('Banners', () => {
  const notice = (code: ErrorCode, fatal = false) => ({ code, error: info(code), fatal });

  it('renders nothing without notices', () => {
    const { container } = render(<Banners notices={[]} />);
    expect(container.firstChild).toBeNull();
  });

  it('uses role=alert for errors and role=status for warnings', () => {
    render(<Banners notices={[notice('AUDIO_PERMISSION_DENIED'), notice('TAB_AUDIO_ENDED')]} />);
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getAllByRole('status')).toHaveLength(1);
  });

  it('shows action buttons only when a handler exists and calls it', () => {
    const reshare = vi.fn();
    render(<Banners notices={[notice('TAB_AUDIO_NOT_SHARED')]} onAction={{ reshare }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Sekme sesini paylaş' }));
    expect(reshare).toHaveBeenCalled();
  });

  it('hides actions without handlers', () => {
    render(<Banners notices={[notice('AUDIO_PERMISSION_DENIED')]} />);
    expect(screen.queryByRole('button', { name: 'Tekrar dene' })).toBeNull();
  });

  it('dismisses non-fatal notices; fatal ones cannot be dismissed', () => {
    const onDismiss = vi.fn();
    render(<Banners notices={[notice('STORAGE_FAILED'), notice('SESSION_NOT_FOUND', true)]} onDismiss={onDismiss} />);
    expect(screen.getAllByRole('button', { name: /bildirimini kapat/ })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: /Döküm diske kaydedilemedi bildirimini kapat/ }));
    expect(onDismiss).toHaveBeenCalledWith('STORAGE_FAILED');
  });

  it('offers tab-only mode when no microphone exists', () => {
    const tabOnly = vi.fn();
    render(<Banners notices={[notice('AUDIO_DEVICE_NOT_FOUND')]} onAction={{ 'tab-only': tabOnly, retry: vi.fn() }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Yalnızca sekme sesini kullan' }));
    expect(tabOnly).toHaveBeenCalled();
  });
});

describe('FontSizeControl', () => {
  it('marks the active size and reports changes', () => {
    const onChange = vi.fn();
    render(<FontSizeControl value="large" onChange={onChange} />);
    expect(screen.getByRole('button', { name: 'Yazı boyutu A+' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Yazı boyutu A' }).getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'Yazı boyutu A+++' }));
    expect(onChange).toHaveBeenCalledWith('xxlarge');
  });
});
