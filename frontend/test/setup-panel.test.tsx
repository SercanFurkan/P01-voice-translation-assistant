import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { BrowserSupport } from '../src/audio/browser';
import { SetupPanel, validateSetup, type SetupPanelProps } from '../src/ui/SetupPanel';
import type { SetupValues } from '../src/ui/settings';
import { configResponse } from './fixtures';

const chromium: BrowserSupport = { chromium: true, canCaptureMic: true, canCaptureTab: true, secureContext: true };
const firefox: BrowserSupport = { chromium: false, canCaptureMic: true, canCaptureTab: false, secureContext: true };
const defaults: SetupValues = { sourceLanguage: 'tr', targetLanguage: 'en', bidirectional: true, mic: true, tab: true };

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
    const src = screen.getByLabelText('I speak') as HTMLSelectElement;
    const tgt = screen.getByLabelText('Translate into') as HTMLSelectElement;
    expect(src.value).toBe('tr');
    expect(tgt.value).toBe('en');
    expect(src.options).toHaveLength(configResponse.languages.length);
    expect(Array.from(src.options).some((o) => o.textContent === 'Türkçe (Turkish)')).toBe(true);
  });

  it('reports changes and swaps languages', () => {
    const props = setup();
    fireEvent.change(screen.getByLabelText('Translate into'), { target: { value: 'de' } });
    expect(props.onChange).toHaveBeenLastCalledWith({ ...defaults, targetLanguage: 'de' });
    fireEvent.click(screen.getByRole('button', { name: 'Swap languages' }));
    expect(props.onChange).toHaveBeenLastCalledWith({ ...defaults, sourceLanguage: 'en', targetLanguage: 'tr' });
  });

  it('toggles bidirectional and the audio sources', () => {
    const props = setup();
    fireEvent.click(screen.getByLabelText(/Translate both ways/));
    expect(props.onChange).toHaveBeenLastCalledWith({ ...defaults, bidirectional: false });
    fireEvent.click(screen.getByLabelText(/Microphone/));
    expect(props.onChange).toHaveBeenLastCalledWith({ ...defaults, mic: false });
    fireEvent.click(screen.getByLabelText(/Meeting tab audio/));
    expect(props.onChange).toHaveBeenLastCalledWith({ ...defaults, tab: false });
  });

  it('starts with the current values', () => {
    const props = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(props.onStart).toHaveBeenCalledWith(defaults);
  });

  it('shows the tab-sharing how-to and the headphones hint when tab audio is on', () => {
    setup();
    expect(screen.getByText(/Also share tab audio/)).toBeTruthy();
    expect(screen.getByText(/Use headphones/)).toBeTruthy();
  });

  it('hides tab hints when tab audio is off', () => {
    setup({ values: { ...defaults, tab: false } });
    expect(screen.queryByText(/Use headphones/)).toBeNull();
  });

  it('blocks Start for identical languages', () => {
    const props = setup({ values: { ...defaults, targetLanguage: 'tr' } });
    expect(screen.getByText('Choose two different languages.')).toBeTruthy();
    const start = screen.getByRole('button', { name: 'Start' }) as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    fireEvent.submit(start.closest('form') as HTMLFormElement);
    expect(props.onStart).not.toHaveBeenCalled();
  });

  it('blocks Start without any audio source', () => {
    setup({ values: { ...defaults, mic: false, tab: false } });
    expect(screen.getByText('Turn on at least one audio source.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Start' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('non-Chromium browsers: tab option disabled with an explanation, mic-only start works', () => {
    const props = setup({ browser: firefox, values: { ...defaults, tab: true } });
    const tab = screen.getByLabelText(/Meeting tab audio/) as HTMLInputElement;
    expect(tab.disabled).toBe(true);
    expect(tab.checked).toBe(false);
    expect(screen.getByText(/microphone only/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(props.onStart).toHaveBeenCalled();
  });

  it('warns on insecure pages', () => {
    setup({ browser: { ...chromium, secureContext: false } });
    expect(screen.getByText(/secure page/)).toBeTruthy();
  });

  it('disables Start while loading config or starting', () => {
    setup({ config: null });
    expect((screen.getByRole('button', { name: 'Start' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('busy state', () => {
    setup({ busy: true });
    expect((screen.getByRole('button', { name: 'Starting…' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows a retryable error when /api/config fails', () => {
    const props = setup({ config: null, configError: 'Cannot reach the server.' });
    expect(screen.getByRole('alert').textContent).toContain('Cannot reach the server.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(props.onRetryConfig).toHaveBeenCalled();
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
