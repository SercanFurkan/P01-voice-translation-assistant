import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClient, type FetchLike } from '../src/net/api';
import { describeSpeakerError } from '../src/copy/messages';
import { copy, UI_LANG } from '../src/copy/copy';
import { NotesDocument } from '../src/meeting/ended/NotesDocument';
import { PrintNotes } from '../src/meeting/ended/PrintNotes';
import { TranscriptStream } from '../src/meeting/live/TranscriptStream';
import { SpeakersApi } from '../src/speakers/speakers-api';
import { notes, segment } from './fixtures';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('ApiClient.json with a body', () => {
  it('sends PATCH with a JSON body and content type, and no body for GET', async () => {
    const fetchImpl = vi.fn<FetchLike>(async () => json({ ok: true }));
    const api = new ApiClient({ fetchImpl });
    await api.json('PATCH', '/x', undefined, { a: 1 });
    const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(init.method).toBe('PATCH');
    expect(init.body).toBe('{"a":1}');
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json');
    await api.json('GET', '/x');
    const [, get] = fetchImpl.mock.calls[1] as [string, RequestInit];
    expect(get.body).toBeUndefined();
    expect((get.headers as Record<string, string>)['Content-Type']).toBeUndefined();
  });

  it('SpeakersApi goes through the shared ApiClient (one fetch for every REST call)', async () => {
    const fetchImpl = vi.fn<FetchLike>(async () => json({ speakers: [], notesStale: false }));
    const client = new ApiClient({ fetchImpl });
    const speakers = new SpeakersApi({}, client);
    await speakers.rename('s1', 'spk-1', 'Ayse');
    await speakers.list('s1');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

describe('describeSpeakerError', () => {
  it('maps a server 400 INVALID_MESSAGE to the bad-characters text, not "try again"', () => {
    const error = { code: 'INVALID_MESSAGE', message: 'bad name', retryable: false } as const;
    expect(describeSpeakerError(error, 400)).toBe(copy.speakers.errorBadChars);
    expect(describeSpeakerError(error, 400)).not.toBe(copy.speakers.errorGeneric);
  });
});

describe('UI labels use the interface language, not the notes language (no Turkish dotted I)', () => {
  const turkish = { ...notes, language: 'tr' as const };

  it('NotesDocument headings and table headers carry the UI lang', () => {
    const { container } = render(<NotesDocument notes={turkish} />);
    expect(container.querySelector('.nd')?.getAttribute('lang') ?? 'tr').not.toBe(UI_LANG);
    const labels = container.querySelectorAll('h4, th');
    expect(labels.length).toBeGreaterThan(0);
    labels.forEach((label) => expect(label.getAttribute('lang')).toBe('en'));
  });

  it('PrintNotes section headings and table headers carry the UI lang', () => {
    render(
      <PrintNotes notes={turkish} segments={[]} languages={null} startedAt="2026-11-20T14:00:00.000Z" durationMs={1000} />,
    );
    const labels = document.body.querySelectorAll('.pn-notes h2, .pn-notes th'); // rendered in a portal
    expect(labels.length).toBeGreaterThan(0);
    labels.forEach((label) => expect(label.getAttribute('lang')).toBe('en'));
  });
});

describe('TranscriptStream keeps the last line in view when the scroller is resized (UB-07)', () => {
  let observers: { callback: () => void; observe: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }[] = [];

  function installObserver() {
    observers = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe = vi.fn();
        disconnect = vi.fn();
        constructor(callback: () => void) {
          observers.push({ callback, observe: this.observe, disconnect: this.disconnect });
        }
      },
    );
  }
  afterEach(() => vi.unstubAllGlobals());

  const props = {
    segments: [segment(0, { text: 'Merhaba' })],
    partial: null,
    draft: null,
    gaps: [],
  };

  function scrollerOf(container: HTMLElement) {
    const element = container.querySelector('.ts-scroll') as HTMLElement;
    Object.defineProperty(element, 'scrollHeight', { configurable: true, value: 1000 });
    Object.defineProperty(element, 'clientHeight', { configurable: true, value: 400 });
    return element;
  }

  it('observes the scroller and re-pins to the end on resize while following', () => {
    installObserver();
    const { container } = render(<TranscriptStream {...props} />);
    const element = scrollerOf(container);
    expect(observers).toHaveLength(1);
    expect(observers[0]?.observe).toHaveBeenCalledWith(element);
    element.scrollTop = 0;
    act(() => observers[0]?.callback());
    expect(element.scrollTop).toBe(1000);
  });

  it('does not pull the reader down after they scrolled up', () => {
    installObserver();
    const { container } = render(<TranscriptStream {...props} />);
    const element = scrollerOf(container);
    element.scrollTop = 100; // 500 px from the end: not following
    fireEvent.scroll(element);
    act(() => observers[0]?.callback());
    expect(element.scrollTop).toBe(100);
  });

  it('stops observing on unmount and never observes a finished transcript', () => {
    installObserver();
    const view = render(<TranscriptStream {...props} />);
    view.unmount();
    expect(observers[0]?.disconnect).toHaveBeenCalled();
    observers = [];
    render(<TranscriptStream {...props} mode="finished" />);
    expect(observers).toHaveLength(0);
  });
});

