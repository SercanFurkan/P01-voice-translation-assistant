import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExtensionCard, EXTENSION_ZIP_URL } from '../src/extension-card/ExtensionCard';

function stubHead(res: { ok: boolean; type?: string } | Error) {
  const fetchMock = vi.fn(async () => {
    if (res instanceof Error) throw res;
    return { ok: res.ok, headers: new Headers({ 'content-type': res.type ?? 'application/zip' }) };
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('extension download card', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('offers the zip download and the four install steps when the file exists', async () => {
    const fetchMock = stubHead({ ok: true });
    render(<ExtensionCard />);
    const link = screen.getByRole('link', { name: /Download the extension \(\.zip\)/ });
    expect(link.getAttribute('href')).toBe(EXTENSION_ZIP_URL);
    expect(link.hasAttribute('download')).toBe(true);
    await waitFor(() => expect(link.getAttribute('aria-disabled')).toBeNull());
    expect(fetchMock).toHaveBeenCalledWith(EXTENSION_ZIP_URL, { method: 'HEAD' });
    expect(screen.getByRole('heading', { name: 'Use Minuvo inside your meeting' })).toBeTruthy();
    expect(screen.getAllByRole('listitem')).toHaveLength(4);
    expect(screen.getByText(/Alt\+M/)).toBeTruthy();
    expect(screen.getByLabelText('Extensions page address').textContent).toBe('chrome://extensions');
  });

  it('copies the extensions address', async () => {
    stubHead({ ok: true });
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    render(<ExtensionCard />);
    screen.getByRole('button', { name: /Copy address/ }).click();
    await waitFor(() => expect(screen.getByText('Copied')).toBeTruthy());
    expect(writeText).toHaveBeenCalledWith('chrome://extensions');
  });

  it.each([
    ['a 404', { ok: false }],
    ['an HTML fallback', { ok: true, type: 'text/html' }],
    ['a network error', new Error('offline')],
  ])('shows the build hint instead of a broken button on %s', async (_label, res) => {
    stubHead(res as { ok: boolean } | Error);
    render(<ExtensionCard />);
    expect(await screen.findByText(/scripts\\start\.cmd/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Download the extension/ })).toBeNull();
  });
});
