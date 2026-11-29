import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { MeetingNotes } from '@p01/shared';
import { PrintNotes, readKeywords } from '../src/meeting/ended/PrintNotes';
import { notes, notesEn, segment } from './fixtures';

const segments = [
  segment(0, {
    text: 'Lansman ne zaman?',
    startMs: 0,
    translation: { status: 'done', language: 'en', text: 'When is the launch?' },
  }),
  segment(1, {
    text: 'مرحبا بالجميع',
    lang: 'ar',
    startMs: 65_000,
    translation: { status: 'done', language: 'en', text: 'Hello everyone' },
  }),
];

function renderPrint(over: Partial<Parameters<typeof PrintNotes>[0]> = {}) {
  render(
    <PrintNotes
      notes={notesEn}
      segments={segments}
      languages="Turkish ⇄ English"
      startedAt="2026-11-20T14:00:00.000Z"
      durationMs={1_800_000}
      {...over}
    />,
  );
  return screen.getByLabelText('Printable meeting notes');
}

describe('PrintNotes', () => {
  it('prints the header: logo, title, date, languages and duration', () => {
    const sheet = renderPrint();
    expect(within(sheet).getByRole('heading', { level: 1, name: 'Launch planning' })).toBeTruthy();
    expect(within(sheet).getByText('Minuvo')).toBeTruthy();
    expect(within(sheet).getByText(/November 2026/)).toBeTruthy();
    expect(within(sheet).getByText('Turkish ⇄ English')).toBeTruthy();
    expect(within(sheet).getByText('30:00')).toBeTruthy();
  });

  it('renders every notes section from the fixture notes', () => {
    const sheet = renderPrint();
    const headings = within(sheet)
      .getAllByRole('heading', { level: 2 })
      .map((h) => h.textContent);
    expect(headings).toEqual(['Summary', 'Key points', 'Decisions', 'Action items', 'Open questions', 'Transcript']);
    expect(within(sheet).getByText('The team agreed on the launch date.')).toBeTruthy();
    expect(within(sheet).getByText('Launch is on track')).toBeTruthy();
    expect(within(sheet).getByText('Launch on Dec 1')).toBeTruthy();
    expect(within(sheet).getByText('What will the enterprise package cost?')).toBeTruthy();
  });

  it('shows action items as a Who / What / When table with Unassigned and No date', () => {
    const sheet = renderPrint();
    const table = within(sheet).getByRole('table');
    expect(within(table).getAllByRole('columnheader').map((c) => c.textContent)).toEqual(['Who', 'What', 'When']);
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText('next Friday')).toBeTruthy();
    expect(within(rows[1]!).getByText('Unassigned')).toBeTruthy();
    expect(within(rows[1]!).getByText('No date')).toBeTruthy();
  });

  it('lists the transcript with timestamps, the original and the translation under it', () => {
    const sheet = renderPrint();
    const items = Array.from(sheet.querySelectorAll<HTMLElement>('.pn-segment'));
    expect(items).toHaveLength(2);
    expect(within(items[0]!).getByText('00:00')).toBeTruthy();
    expect(within(items[1]!).getByText('01:05')).toBeTruthy();
    const original = within(items[0]!).getByText('Lansman ne zaman?');
    const translation = within(items[0]!).getByText('When is the launch?');
    expect(original.compareDocumentPosition(translation) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('lets the browser pick the text direction, so right-to-left text works', () => {
    const sheet = renderPrint();
    const arabic = within(sheet).getByText('مرحبا بالجميع');
    expect(arabic.getAttribute('dir')).toBe('auto');
    expect(arabic.getAttribute('lang')).toBe('ar');
    expect(within(sheet).getByText('Hello everyone').getAttribute('dir')).toBe('auto');
  });

  it('omits the keywords when the notes have none', () => {
    const sheet = renderPrint();
    expect(within(sheet).queryByRole('list', { name: 'Keywords' })).toBeNull();
  });

  it('shows keywords as chips under the summary when notes.keywords exists', () => {
    const withKeywords = { ...notesEn, keywords: ['launch', 'enterprise', '  ', 7] } as unknown as MeetingNotes;
    const sheet = renderPrint({ notes: withKeywords });
    const chips = within(within(sheet).getByRole('list', { name: 'Keywords' })).getAllByRole('listitem');
    expect(chips.map((c) => c.textContent)).toEqual(['launch', 'enterprise']);
    const summary = within(sheet).getByRole('heading', { level: 2, name: 'Summary' }).closest('section')!;
    expect(summary.contains(chips[0]!)).toBe(true);
  });

  it('reads keywords defensively', () => {
    expect(readKeywords(null)).toEqual([]);
    expect(readKeywords(notes)).toEqual([]);
    expect(readKeywords({ ...notes, keywords: 'nope' } as unknown as MeetingNotes)).toEqual([]);
    expect(readKeywords({ ...notes, keywords: [{ text: 'a' }, null, 'b'] } as unknown as MeetingNotes)).toEqual(['a', 'b']);
  });

  it('without notes it prints a clear message and still the transcript', () => {
    const sheet = renderPrint({ notes: null });
    expect(within(sheet).getByRole('note').textContent).toMatch(/notes are not available/i);
    expect(within(sheet).getByRole('heading', { level: 1, name: 'Meeting transcript' })).toBeTruthy();
    expect(within(sheet).queryByRole('table')).toBeNull();
    expect(within(sheet).queryByRole('heading', { name: 'Summary' })).toBeNull();
    expect(within(sheet).getByText('Lansman ne zaman?')).toBeTruthy();
  });

  it('says so when the transcript is empty and leaves out missing facts', () => {
    const sheet = renderPrint({ segments: [], startedAt: null, durationMs: null, languages: null });
    expect(within(sheet).getByText('Transcript is empty')).toBeTruthy();
    expect(within(sheet).queryByText('Duration')).toBeNull();
    expect(within(sheet).queryByText('Date')).toBeNull();
  });

  it('is portaled to the body so the print stylesheet can hide everything else', () => {
    const sheet = renderPrint();
    expect(sheet.parentElement).toBe(document.body);
    expect(sheet.classList.contains('print-root')).toBe(true);
  });
});
