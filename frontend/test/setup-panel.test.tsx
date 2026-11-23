import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { BrowserSupport } from '../src/audio/browser';
import { SetupPanel, validateSetup, type SetupPanelProps } from '../src/ui/SetupPanel';
import type { SetupValues } from '../src/ui/settings';
import { configResponse } from './fixtures';

const chromium: BrowserSupport = { chromium: true, canCaptureMic: true, canCaptureTab: true, secureContext: true };
const firefox: BrowserSupport = { chromium: false, canCaptureMic: true, canCaptureTab: false, secureContext: true };
const defaults: SetupValues = { sourceLanguage: 'tr', targetLanguage: 'en', bidirectional: true, mic: true, tab: true, notesLanguage: null };

function setup(over: Partial<SetupPanelProps> = {}) {
  const props: SetupPanelProps = {
    config: configResponse,
    configError: null,
    values: defaults,
    browser: chromium,
    busy: false,
    onChange: vi.fn(),
    onStart: vi.fn(),
    onRetryConfig: vi.fn(),
    ...over,
  };
  render(<SetupPanel {...props} />);
  return props;
}

describe('SetupPanel', () => {
  it('shows languages from /api/config with Turkish → English defaults', () => {
    setup();
    const src = screen.getByLabelText('Konuşulan dil') as HTMLSelectElement;
    const tgt = screen.getByLabelText('Çeviri dili') as HTMLSelectElement;
    expect(src.value).toBe('tr');
    expect(tgt.value).toBe('en');
    expect(src.options).toHaveLength(configResponse.languages.length);
    expect(Array.from(src.options).some((o) => o.textContent === 'Türkçe')).toBe(true);
  });

  it('reports changes and swaps languages', () => {
    const props = setup();
    fireEvent.change(screen.getByLabelText('Çeviri dili'), { target: { value: 'de' } });
    expect(props.onChange).toHaveBeenLastCalledWith({ ...defaults, targetLanguage: 'de' });
    fireEvent.click(screen.getByRole('button', { name: 'Dillerin yerini değiştir' }));
    expect(props.onChange).toHaveBeenLastCalledWith({ ...defaults, sourceLanguage: 'en', targetLanguage: 'tr' });
  });

  it('toggles bidirectional and the audio sources', () => {
    const props = setup();
    fireEvent.click(screen.getByLabelText(/İki yönlü çeviri/));
    expect(props.onChange).toHaveBeenLastCalledWith({ ...defaults, bidirectional: false });
    fireEvent.click(screen.getByLabelText(/Mikrofon/));
    expect(props.onChange).toHaveBeenLastCalledWith({ ...defaults, mic: false });
    fireEvent.click(screen.getByLabelText(/Toplantı sekmesi/));
    expect(props.onChange).toHaveBeenLastCalledWith({ ...defaults, tab: false });
  });

  it('starts with the current values', () => {
    const props = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Çeviriyi başlat' }));
    expect(props.onStart).toHaveBeenCalledWith(defaults);
  });

  it('shows the tab-sharing how-to and the headphones hint when tab audio is on', () => {
    setup();
    expect(screen.getByText(/sekme sesini paylaşma seçeneğini açın/)).toBeTruthy();
    expect(screen.getByText(/Yankıyı önlemek için kulaklık/)).toBeTruthy();
  });

  it('hides tab hints when tab audio is off', () => {
    setup({ values: { ...defaults, tab: false } });
    expect(screen.queryByText(/Yankıyı önlemek için kulaklık/)).toBeNull();
  });

  it('blocks Start for identical languages', () => {
    const props = setup({ values: { ...defaults, targetLanguage: 'tr' } });
    expect(screen.getByText('İki farklı dil seçin.')).toBeTruthy();
    const start = screen.getByRole('button', { name: 'Çeviriyi başlat' }) as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    fireEvent.submit(start.closest('form') as HTMLFormElement);
    expect(props.onStart).not.toHaveBeenCalled();
  });

  it('blocks Start without any audio source', () => {
    setup({ values: { ...defaults, mic: false, tab: false } });
    expect(screen.getByText('En az bir ses kaynağını açın.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Çeviriyi başlat' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('non-Chromium browsers: tab option disabled with an explanation, mic-only start works', () => {
    const props = setup({ browser: firefox, values: { ...defaults, tab: true } });
    const tab = screen.getByLabelText(/Toplantı sekmesi/) as HTMLInputElement;
    expect(tab.disabled).toBe(true);
    expect(tab.checked).toBe(false);
    expect(screen.getByText(/bilgisayarda Chrome veya Edge/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Çeviriyi başlat' }));
    expect(props.onStart).toHaveBeenCalled();
  });

  it('warns on insecure pages', () => {
    setup({ browser: { ...chromium, secureContext: false } });
    expect(screen.getByText(/localhost veya HTTPS/)).toBeTruthy();
  });

  it('disables Start while loading config or starting', () => {
    setup({ config: null });
    expect((screen.getByRole('button', { name: 'Çeviriyi başlat' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('busy state', () => {
    setup({ busy: true });
    expect((screen.getByRole('button', { name: 'Başlatılıyor…' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows a retryable error when /api/config fails', () => {
    const props = setup({ config: null, configError: 'Cannot reach the server.' });
    expect(screen.getByRole('alert').textContent).toContain('Sunucuya ulaşılamadı');
    expect(screen.getByRole('alert').textContent).not.toContain('Cannot reach the server.');
    fireEvent.click(screen.getByRole('button', { name: 'Tekrar dene' }));
    expect(props.onRetryConfig).toHaveBeenCalled();
  });
});

describe('SetupPanel: notes language and permission explainer', () => {
  it('offers source / target / both with the default rule preselected (tr in the pair -> Turkish)', () => {
    setup();
    const group = screen.getByRole('radiogroup', { name: 'Not dili' });
    const names = within(group).getAllByRole('radio').map((r) => r.closest('label')?.textContent);
    expect(names).toEqual(['Türkçe', 'İngilizce', 'İki dilde']);
    expect((within(group).getByRole('radio', { name: 'Türkçe' }) as HTMLInputElement).checked).toBe(true);
  });

  it('default is the target language when Turkish is not in the pair', () => {
    setup({ values: { ...defaults, sourceLanguage: 'de', targetLanguage: 'en' } });
    expect((screen.getByRole('radio', { name: 'İngilizce' }) as HTMLInputElement).checked).toBe(true);
  });

  it('reports the choice, including "both"', () => {
    const props = setup();
    fireEvent.click(screen.getByRole('radio', { name: 'İki dilde' }));
    expect(props.onChange).toHaveBeenLastCalledWith({ ...defaults, notesLanguage: 'both' });
    fireEvent.click(screen.getByRole('radio', { name: 'İngilizce' }));
    expect(props.onChange).toHaveBeenLastCalledWith({ ...defaults, notesLanguage: 'en' });
  });

  it('a stored choice that no longer fits the pair falls back to the default', () => {
    setup({ values: { ...defaults, sourceLanguage: 'de', targetLanguage: 'fr', notesLanguage: 'tr' } });
    expect((screen.getByRole('radio', { name: 'Fransızca' }) as HTMLInputElement).checked).toBe(true);
  });

  it('explains only the permission prompts that apply', () => {
    const { unmount } = render(<></>);
    unmount();
    setup({ values: { ...defaults, tab: false } });
    expect(screen.getByText(/Mikrofon izni/)).toBeTruthy();
    expect(screen.queryByText(/Paylaşım penceresinde/)).toBeNull();
  });

  it('config still loading: controls are disabled and a status explains why', () => {
    setup({ config: null });
    expect((screen.getByLabelText('Konuşulan dil') as HTMLSelectElement).disabled).toBe(true);
    expect(screen.getByRole('status').textContent).toContain('Toplantı ayarları yükleniyor…');
    expect(document.querySelector('form')?.getAttribute('aria-busy')).toBe('true');
  });
});

describe('validateSetup', () => {
  it('accepts valid input', () => {
    expect(validateSetup(defaults, chromium)).toBeNull();
    expect(validateSetup({ ...defaults, tab: false }, firefox)).toBeNull();
  });
  it('rejects tab-only on browsers without tab capture', () => {
    expect(validateSetup({ ...defaults, mic: false, tab: true }, firefox)).not.toBeNull();
  });
});
