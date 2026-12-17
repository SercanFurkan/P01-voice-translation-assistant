import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NotesExports } from '../src/meeting/ended/NotesExports';
import { buildNotesMarkdown } from '../src/meeting/ended/notes-markdown';
import { notes, segment } from './fixtures';

const fixedNow = () => new Date(2026, 10, 29, 10, 0, 0);
const segments = [segment(0, { text: 'Merhaba.', translation: { status: 'done', language: 'en', text: 'Hello.' } })];

function setClipboard(value: unknown) {
  Object.defineProperty(navigator, 'clipboard', { value, configurable: true });
}

describe('NotesExports', () => {
  beforeEach(() => {
    URL.createObjectURL = vi.fn(() => 'blob:minuvo');
    URL.revokeObjectURL = vi.fn();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    setClipboard(undefined);
  });

  it('Copy for Notion writes the Markdown to the clipboard and shows the paste toast', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard({ writeText });
    render(<NotesExports notes={notes} segments={segments} now={fixedNow} />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy for Notion' }));
    expect((await screen.findByRole('status')).textContent).toContain('Copied. Paste it into a Notion page.');
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(buildNotesMarkdown({ notes, segments, date: fixedNow() }));
    expect(writeText.mock.calls[0]![0]).toContain('- [ ] **Ayşe**: Duyuruyu hazırla');
  });

  it('shows a friendly error when the clipboard is unavailable', async () => {
    setClipboard(undefined);
    render(<NotesExports notes={notes} segments={segments} now={fixedNow} />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy for Notion' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Copying is not available here');
    expect(screen.queryByText(/Copied/)).toBeNull();
  });

  it('shows the same error when writing to the clipboard is refused', async () => {
    setClipboard({ writeText: vi.fn().mockRejectedValue(new Error('denied')) });
    render(<NotesExports notes={notes} segments={segments} now={fixedNow} />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy for Notion' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Copying is not available here');
  });

  it('Add to NotebookLM downloads a dated .md file and shows the hint with a safe link', async () => {
    const clicked: Array<{ download: string; href: string }> = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push({ download: this.download, href: this.href });
    });
    render(<NotesExports notes={notes} segments={segments} now={fixedNow} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add to NotebookLM' }));

    expect(clicked).toEqual([{ download: 'minuvo-notes-2026-11-29.md', href: 'blob:minuvo' }]);
    const blob = vi.mocked(URL.createObjectURL).mock.calls[0]![0] as Blob;
    expect(blob.type).toContain('text/markdown');
    expect(await blob.text()).toBe(buildNotesMarkdown({ notes, segments, date: fixedNow() }));

    expect((await screen.findByRole('status')).textContent).toContain('In NotebookLM, add this file as a source.');
    const link = screen.getByRole('link', { name: 'Open NotebookLM' });
    expect(link.getAttribute('href')).toBe('https://notebooklm.google.com');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('works without notes: the transcript alone is exported', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard({ writeText });
    render(<NotesExports notes={null} segments={segments} now={fixedNow} />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy for Notion' }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(writeText.mock.calls[0]![0]).toContain('The notes are not ready yet.');
  });

  it('renders nothing when there is neither a transcript nor notes', () => {
    const { container } = render(<NotesExports notes={null} segments={[]} />);
    expect(container.firstChild).toBeNull();
  });

  it('the toast can be dismissed', async () => {
    setClipboard({ writeText: vi.fn().mockResolvedValue(undefined) });
    render(<NotesExports notes={notes} segments={segments} now={fixedNow} />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy for Notion' }));
    await screen.findByRole('status');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    });
    expect(screen.queryByRole('status')).toBeNull();
  });
});
