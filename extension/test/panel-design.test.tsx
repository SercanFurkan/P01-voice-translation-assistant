// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import type { MeetingNotes } from '@p01/shared';
import { NotesView } from '../src/panel/NotesView';
import { Subtitles, VISIBLE_ROWS, visibleRows } from '../src/panel/Subtitles';
import type { PanelRow } from '../src/panel/reducer';
import { buildSpeakerViews } from '../src/panel/speakers';

(globalThis as unknown as Record<string, unknown>)['IS_REACT_ACT_ENVIRONMENT'] = true;

const rows = (n: number, partial = false): PanelRow[] => [
  ...Array.from({ length: n }, (_, i): PanelRow => ({
    id: `r${i}`, index: i, text: `Orijinal ${i}`, final: true, revision: 1, speakerId: i % 2 ? 'b' : 'a',
    translation: { text: `Çeviri ${i}`, status: 'done' },
  })),
  ...(partial ? [{ id: 'p', index: 999, text: 'yarım cümle', final: false, revision: 1, translation: null } satisfies PanelRow] : []),
];
const views = buildSpeakerViews([
  { id: 'a', ordinal: 1, label: 'Speaker 1', displayName: 'Ayşe', origin: 'manual', mergedInto: null },
  { id: 'b', ordinal: 2, label: 'Speaker 2', displayName: null, origin: 'diarization', mergedInto: null },
]);

describe('subtitle window', () => {
  afterEach(cleanup);

  it('keeps only the newest rows in subtitle mode, all rows in full mode', () => {
    const all = rows(12, true);
    expect(visibleRows(all, false)).toHaveLength(VISIBLE_ROWS);
    expect(visibleRows(all, false).at(-1)?.id).toBe('p');
    expect(visibleRows(all, true)).toHaveLength(13);
    expect(visibleRows(rows(3), false)).toHaveLength(3);
  });

  it('renders translation below the original, fades by age, and drops the oldest rows from the DOM', () => {
    const { container } = render(<Subtitles rows={rows(10, true)} speakers={views} showAll={false} />);
    const rendered = container.querySelectorAll('.row');
    expect(rendered).toHaveLength(VISIBLE_ROWS);
    expect(rendered[rendered.length - 1]!.getAttribute('data-age')).toBe('0');
    expect(rendered[0]!.getAttribute('data-age')).toBe(String(VISIBLE_ROWS - 1));
    expect(screen.queryByText('Orijinal 0')).toBeNull();
    const html = container.innerHTML;
    expect(html.indexOf('Orijinal 9')).toBeLessThan(html.indexOf('Çeviri 9'));
    expect(container.querySelector('[role="log"]')!.getAttribute('aria-live')).toBe('polite');
  });

  it('full mode shows everything without fading attributes', () => {
    const { container } = render(<Subtitles rows={rows(10)} speakers={views} showAll />);
    expect(container.querySelectorAll('.row')).toHaveLength(10);
    expect(container.querySelector('[data-age]')).toBeNull();
    expect(container.querySelector('.subs')!.classList.contains('is-all')).toBe(true);
  });

  it('shows a waiting hint when live with no rows, and speaker names only when the speaker changes', () => {
    const { container, rerender } = render(<Subtitles rows={[]} speakers={views} showAll={false} waiting />);
    expect(screen.getByText('Konuşma bekleniyor')).toBeTruthy();
    const same: PanelRow[] = [rows(1)[0]!, { ...rows(2)[1]!, speakerId: 'a' }];
    rerender(<Subtitles rows={same} speakers={views} showAll={false} />);
    expect(container.querySelectorAll('.spk')).toHaveLength(1);
    fireEvent.click(container.querySelector('.subs')!); // no throw on interaction
  });
});

describe('notes chips', () => {
  const notes = {
    language: 'tr', title: 'Plan', overview: 'Özet', keyPoints: [], openQuestions: [],
    decisions: [{ text: 'A' }, { text: 'B' }],
    actionItems: [{ owner: 'Ali', task: 'Yap', due: 'Cuma', ownerSpeakerId: 'b' }],
  } as unknown as MeetingNotes;
  it('numbers decisions and colours the owner chip like the speaker', () => {
    const h = renderToStaticMarkup(<NotesView notes={notes} speakers={views} />);
    expect(h).toContain('class="no"');
    expect(h).toContain('data-color="2"');
    expect(h).toContain('<strong class="owner">Konuşmacı 2</strong>');
    expect(h).toContain('class="due"');
  });
  it('an owner without a known speaker gets a plain chip', () => {
    const h = renderToStaticMarkup(<NotesView notes={{ ...notes, actionItems: [{ owner: 'Ali', task: 'Yap', due: null }] } as unknown as MeetingNotes} />);
    expect(h).toContain('<strong class="owner">Ali</strong>');
    expect(h).not.toContain('data-color');
    expect(h).not.toContain('class="due"');
  });
});
