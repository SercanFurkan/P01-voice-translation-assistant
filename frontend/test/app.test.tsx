import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ErrorInfo, ServerMessage } from '@p01/shared';
import { App } from '../src/App';
import { CaptureError } from '../src/audio/capture';
import type { BrowserSupport } from '../src/audio/browser';
import { ApiError } from '../src/net/api';
import { SessionClient } from '../src/net/ws-client';
import type { AudioCaptureLike, CaptureHandlers, MeetingServices } from '../src/state/services';
import { FakeWebSocket } from './fake-websocket';
import { configResponse, deferred, downloads, segment, services as realServices, startedMessage, summary } from './fixtures';

const chromium: BrowserSupport = { chromium: true, canCaptureMic: true, canCaptureTab: true, secureContext: true };

interface Harness {
  services: MeetingServices;
  capture: {
    start: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
    setMicEnabled: ReturnType<typeof vi.fn>;
    reshareTab: ReturnType<typeof vi.fn>;
  };
  handlers: () => CaptureHandlers;
  api: {
    getConfig: ReturnType<typeof vi.fn>;
    getSession: ReturnType<typeof vi.fn>;
    getSummary: ReturnType<typeof vi.fn>;
    requestSummary: ReturnType<typeof vi.fn>;
  };
}

function harness(over: { browser?: BrowserSupport; captureStart?: () => Promise<unknown> } = {}): Harness {
  let handlers: CaptureHandlers | null = null;
  const capture = {
    start: vi.fn(over.captureStart ?? (async () => ({ active: { mic: true, tab: false }, issues: [] }))),
    stop: vi.fn(),
    setMicEnabled: vi.fn(),
    reshareTab: vi.fn(async () => null),
  };
  const api = {
    getConfig: vi.fn(async () => configResponse),
    getSession: vi.fn(async () => {
      throw new Error('offline');
    }),
    getSummary: vi.fn(async () => {
      throw new Error('offline');
    }),
    requestSummary: vi.fn(async () => ({ status: 'pending' as const })),
  };
  const services: MeetingServices = {
    api: api as unknown as MeetingServices['api'],
    browser: over.browser ?? chromium,
    createClient: ({ resumeGraceMs }) =>
      new SessionClient({ url: 'ws://test/ws', createSocket: (u) => new FakeWebSocket(u), resumeGraceMs }),
    createCapture: (h) => {
      handlers = h;
      return capture as unknown as AudioCaptureLike;
    },
  };
  return { services, capture, api, handlers: () => handlers as CaptureHandlers };
}

async function renderApp(h: Harness) {
  render(<App services={h.services} />);
  await waitFor(() => expect((screen.getByRole('button', { name: 'Çeviriyi başlat' }) as HTMLButtonElement).disabled).toBe(false));
}

const ws = () => FakeWebSocket.last;
const serve = (...messages: (ServerMessage | { type: string })[]) =>
  act(() => {
    for (const m of messages) ws().receive(m);
  });

async function startSession(h: Harness) {
  await renderApp(h);
  fireEvent.click(screen.getByRole('button', { name: 'Çeviriyi başlat' }));
  await waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
  act(() => ws().open());
  serve(startedMessage);
}

async function startSessionWithFakeClock(h: Harness) {
  vi.useFakeTimers();
  await act(async () => {
    render(<App services={h.services} />);
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Çeviriyi başlat' }));
  });
  act(() => ws().open());
  serve(startedMessage);
}

const final = (index: number, over = {}): ServerMessage => ({ type: 'transcript.final', segment: segment(index, over) });
const err = (code: string, retryable = true): ErrorInfo => ({ code: code as never, message: `m ${code}`, retryable });

beforeEach(() => {
  FakeWebSocket.reset();
  localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('App: setup → live', () => {
  it('starts capture first, then opens the session with the chosen languages', async () => {
    const h = harness();
    await renderApp(h);
    fireEvent.change(screen.getByLabelText('Çeviri dili'), { target: { value: 'de' } });
    fireEvent.click(screen.getByRole('button', { name: 'Çeviriyi başlat' }));

    await waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    expect(h.capture.start).toHaveBeenCalledWith({ mic: true, tab: true });
    act(() => ws().open());
    expect(ws().jsonSent[0]).toMatchObject({
      type: 'session.start',
      config: { sourceLanguage: 'tr', targetLanguage: 'de', bidirectional: true, audioSources: ['mic'] },
    });
  });

  it('Stop cancels audio permission and a late grant cannot start or interrupt a newer attempt', async () => {
    const h = harness();
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    const granted = { active: { mic: true, tab: false }, issues: [] };
    h.capture.start.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    await renderApp(h);

    fireEvent.click(screen.getByRole('button', { name: 'Çeviriyi başlat' }));
    expect(screen.getByText('Ses erişimi bekleniyor…')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Başlatmayı iptal et' }));
    expect(h.capture.stop).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Çeviriyi başlat' }));
    await act(async () => first.resolve(granted));
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(screen.getByText('Ses erişimi bekleniyor…')).toBeTruthy();

    await act(async () => second.resolve(granted));
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(screen.queryByText('Ses erişimi bekleniyor…')).toBeNull();
  });

  it('unmount cancels pending capture before it can open a socket', async () => {
    const prompt = deferred<unknown>();
    const h = harness({ captureStart: () => prompt.promise });
    const { unmount } = render(<App services={h.services} />);
    await waitFor(() => expect((screen.getByRole('button', { name: 'Çeviriyi başlat' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Çeviriyi başlat' }));

    unmount();
    await act(async () => prompt.resolve({ active: { mic: true, tab: false }, issues: [] }));

    expect(h.capture.stop).toHaveBeenCalledTimes(1);
    expect(FakeWebSocket.instances).toHaveLength(0);
  });

  it('forwards captured frames to the socket once the session is ready', async () => {
    const h = harness();
    await startSession(h);
    act(() => h.handlers().onFrame(new Int16Array(1600).buffer));
    expect(ws().binarySent).toHaveLength(1);
    expect(ws().binarySent[0]?.byteLength).toBe(3200);
  });

  it('shows partials faded, finals normal, and translations under the original', async () => {
    const h = harness();
    await startSession(h);
    serve(
      { type: 'transcript.partial', segmentId: 'seg-000001', revision: 1, text: 'Merha', language: 'tr', startMs: 0 },
      { type: 'transcript.partial', segmentId: 'seg-000001', revision: 2, text: 'Merhaba herkese', language: 'tr', startMs: 0 },
    );
    expect(document.querySelector('.segment--partial')?.textContent).toContain('Merhaba herkese');

    serve(final(0, { text: 'Merhaba herkese.' }));
    expect(document.querySelector('.segment--partial')).toBeNull();
    expect(screen.getByText('Çevriliyor…')).toBeTruthy();

    serve(
      { type: 'translation.partial', segmentId: 'seg-000001', language: 'en', text: 'Hello' },
      { type: 'translation.final', segmentId: 'seg-000001', language: 'en', text: 'Hello everyone.', translationMs: 300, pipelineMs: 1500 },
    );
    const item = document.querySelector('.segment') as HTMLElement;
    expect(within(item).getByText('Merhaba herkese.')).toBeTruthy();
    expect(within(item).getByText('Hello everyone.')).toBeTruthy();
  });

  it('status pills and the MOCK badge follow server status messages', async () => {
    const h = harness();
    await startSession(h);
    serve({
      type: 'status',
      sessionId: 's1',
      state: 'active',
      stt: 'connected',
      translation: 'ok',
      services: { ...realServices, translator: { model: 'mock', mode: 'mock' } },
    });
    const bar = screen.getByLabelText('Oturum durumu').textContent ?? '';
    expect(bar).toContain('Bağlantı: Bağlı');
    expect(bar).toContain('Konuşma tanıma: Dinliyor');
    expect(screen.getByText('Karma mod')).toBeTruthy();
  });

  it('retry link on a failed translation sends translation.retry', async () => {
    const h = harness();
    await startSession(h);
    serve(final(0), { type: 'translation.failed', segmentId: 'seg-000001', error: err('TRANSLATION_TIMEOUT') });
    fireEvent.click(screen.getByRole('button', { name: 'Tekrar dene' }));
    expect(ws().jsonSent.at(-1)).toEqual({ type: 'translation.retry', segmentId: 'seg-000001' });
    expect(screen.getByText('Çevriliyor…')).toBeTruthy(); // optimistic
  });

  it('the mic toggle mutes inside the capture pipeline', async () => {
    const h = harness();
    await startSession(h);
    fireEvent.click(screen.getByRole('button', { name: 'Mikrofon' }));
    expect(h.capture.setMicEnabled).toHaveBeenLastCalledWith(false);
    expect(screen.getByRole('button', { name: 'Mikrofon' }).getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'Mikrofon' }));
    expect(h.capture.setMicEnabled).toHaveBeenLastCalledWith(true);
  });

  it('downloads are available during the session', async () => {
    const h = harness();
    await startSession(h);
    const links = screen.getAllByRole('link', { name: /Dökümü indir/ });
    expect(links.map((l) => l.getAttribute('href'))).toEqual([downloads.markdown, downloads.text]);
  });

  it('settings are remembered', async () => {
    const h = harness();
    await renderApp(h);
    fireEvent.change(screen.getByLabelText('Konuşulan dil'), { target: { value: 'fr' } });
    fireEvent.click(screen.getByRole('button', { name: 'Yazı boyutu A++' }));
    expect(JSON.parse(localStorage.getItem('p01.settings.v1') ?? '{}')).toMatchObject({
      setup: { sourceLanguage: 'fr' },
      fontSize: 'xlarge',
    });
    expect(document.querySelector('.app')?.getAttribute('data-font')).toBe('xlarge');
  });
});

describe('App: capture problems', () => {
  it('mic permission denied: stays on the setup screen with a helpful banner and Try again', async () => {
    const info: ErrorInfo = { code: 'AUDIO_PERMISSION_DENIED', message: 'denied', retryable: true };
    const h = harness({
      captureStart: async () => {
        throw new CaptureError(info);
      },
    });
    await renderApp(h);
    fireEvent.click(screen.getByRole('button', { name: 'Çeviriyi başlat' }));
    await screen.findByText('Mikrofon izni engellendi');
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Çeviriyi başlat' })).toBeTruthy(); // setup visible
    expect(h.capture.stop).toHaveBeenCalled();

    h.capture.start.mockResolvedValueOnce({ active: { mic: true, tab: false }, issues: [] });
    fireEvent.click(screen.getByRole('button', { name: 'Tekrar dene' }));
    await waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
  });

  it('no microphone: offers tab-only', async () => {
    const h = harness({
      captureStart: async () => {
        throw new CaptureError({ code: 'AUDIO_DEVICE_NOT_FOUND', message: 'none', retryable: true });
      },
    });
    await renderApp(h);
    fireEvent.click(screen.getByRole('button', { name: 'Çeviriyi başlat' }));
    await screen.findByText('Mikrofon bulunamadı');
    h.capture.start.mockResolvedValueOnce({ active: { mic: false, tab: true }, issues: [] });
    fireEvent.click(screen.getByRole('button', { name: 'Yalnızca sekme sesini kullan' }));
    await waitFor(() => expect(h.capture.start).toHaveBeenLastCalledWith({ mic: false, tab: true }));
  });

  it('tab not shared: session runs mic-only, warning + re-share button', async () => {
    const h = harness({
      captureStart: async () => ({
        active: { mic: true, tab: false },
        issues: [{ code: 'TAB_AUDIO_NOT_SHARED', message: 'x', retryable: true }],
      }),
    });
    await startSession(h);
    expect(screen.getByText('Toplantı sekmesinden ses alınmıyor')).toBeTruthy();
    const reshare = screen.getAllByRole('button', { name: 'Sekme sesini paylaş' });
    expect(reshare.length).toBeGreaterThanOrEqual(1);
    fireEvent.click(reshare[0] as HTMLElement);
    await waitFor(() => expect(h.capture.reshareTab).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByText('Toplantı sekmesinden ses alınmıyor')).toBeNull());
  });

  it('tab sharing stopped mid-meeting: warning appears', async () => {
    const h = harness({ captureStart: async () => ({ active: { mic: true, tab: true }, issues: [] }) });
    await startSession(h);
    expect(screen.getByText(/Yankıyı önlemek için kulaklık/)).toBeTruthy();
    act(() => h.handlers().onIssue({ code: 'TAB_AUDIO_ENDED', message: 'x', retryable: true }));
    expect(screen.getByText('Sekme paylaşımı durdu')).toBeTruthy();
    expect(screen.queryByText(/Yankıyı önlemek için kulaklık/)).toBeNull();
  });

  it('re-share failure keeps the warning', async () => {
    const h = harness({
      captureStart: async () => ({
        active: { mic: true, tab: false },
        issues: [{ code: 'TAB_AUDIO_NOT_SHARED', message: 'x', retryable: true }],
      }),
    });
    await startSession(h);
    h.capture.reshareTab.mockResolvedValueOnce({ code: 'TAB_AUDIO_NOT_SHARED', message: 'x', retryable: true });
    fireEvent.click(screen.getAllByRole('button', { name: 'Sekme sesini paylaş' })[0] as HTMLElement);
    await waitFor(() => expect(h.capture.reshareTab).toHaveBeenCalled());
    expect(screen.getByText('Toplantı sekmesinden ses alınmıyor')).toBeTruthy();
  });
});

describe('App: server and connection problems', () => {
  it('fatal STT_AUTH_FAILED at start: back to setup with the key hint', async () => {
    const h = harness();
    await renderApp(h);
    fireEvent.click(screen.getByRole('button', { name: 'Çeviriyi başlat' }));
    await waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    act(() => ws().open());
    serve({ type: 'error', fatal: true, error: err('STT_AUTH_FAILED', false) });
    act(() => ws().drop(1008));
    expect(screen.getByRole('alert').textContent).toContain('Konuşma tanıma hizmetine erişilemedi');
    expect(screen.getByRole('alert').textContent).not.toContain(err('STT_AUTH_FAILED', false).message);
    expect(screen.getByRole('button', { name: 'Çeviriyi başlat' })).toBeTruthy();
    expect(h.capture.stop).toHaveBeenCalled();
  });

  it('non-fatal warnings show as banners and can be dismissed', async () => {
    const h = harness();
    await startSession(h);
    serve({ type: 'error', fatal: false, error: err('STORAGE_FAILED') });
    expect(screen.getByText('Döküm diske kaydedilemedi')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /bildirimini kapat/ }));
    expect(screen.queryByText('Döküm diske kaydedilemedi')).toBeNull();
  });

  it('connection drop: Reconnecting pill, then the snapshot restores the transcript and shows a gap if audio was dropped', async () => {
    vi.useFakeTimers();
    const h = harness();
    render(<App services={h.services} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Çeviriyi başlat' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    act(() => ws().open());
    serve(startedMessage, final(0));

    act(() => ws().drop());
    expect(screen.getByLabelText('Oturum durumu').textContent).toContain('Bağlantı: Yeniden bağlanıyor…');

    // 15 s of audio while offline: 5 s must be dropped
    act(() => {
      for (let i = 0; i < 150; i++) h.handlers().onFrame(new Int16Array(1600).buffer);
    });
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(FakeWebSocket.instances).toHaveLength(2);
    act(() => ws().open());
    serve({
      type: 'session.snapshot',
      sessionId: 's1',
      state: 'active',
      config: startedMessage.config,
      startedAt: startedMessage.startedAt,
      segments: [segment(0), segment(1)],
      partial: null,
      summaryStatus: 'not_started',
      services: realServices,
      downloads,
    });
    expect(screen.getByLabelText('Oturum durumu').textContent).toContain('Bağlantı: Bağlı');
    expect(document.querySelectorAll('.segment')).toHaveLength(2);
    expect(screen.getByRole('separator', { name: /Ses kesintisi/ }).textContent).toContain('Yaklaşık 5 sn');
  });

  it('server lost the session on resume: transcript stays, downloads and new-session offered', async () => {
    vi.useFakeTimers();
    const h = harness();
    render(<App services={h.services} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Çeviriyi başlat' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    act(() => ws().open());
    serve(startedMessage, final(0, { text: 'kept text' }));
    act(() => ws().drop());
    act(() => {
      vi.advanceTimersByTime(500);
    });
    act(() => ws().open());
    serve({ type: 'error', fatal: true, error: err('SESSION_NOT_FOUND', false) });
    act(() => ws().drop(1008));

    expect(screen.getByText('Sunucudaki oturuma ulaşılamadı')).toBeTruthy();
    expect(screen.getByText('kept text')).toBeTruthy();
    expect(screen.getAllByRole('link').map((l) => l.getAttribute('href'))).toContain(downloads.markdown);
    expect(screen.getAllByRole('button', { name: 'Yeni toplantı' }).length).toBeGreaterThan(0);
  });
});

describe('App: end flow', () => {
  const ended: ServerMessage = {
    type: 'session.ended',
    sessionId: 's1',
    endedAt: '2026-11-20T15:00:00.000Z',
    durationMs: 65_000,
    segmentCount: 1,
    reason: 'user',
    downloads,
    summaryStatus: 'pending',
  };

  it('Stop sends session.end, then shows the end panel, then the summary', async () => {
    const h = harness();
    await startSession(h);
    serve(final(0));
    fireEvent.click(screen.getByRole('button', { name: 'Bitir ve özetle' }));
    expect(ws().jsonSent.at(-1)).toEqual({ type: 'session.end' });
    expect(h.capture.stop).toHaveBeenCalled();
    expect((screen.getByRole('button', { name: 'Bitiriliyor…' }) as HTMLButtonElement).disabled).toBe(true);

    serve(ended);
    expect(screen.getByRole('heading', { name: 'Toplantı tamamlandı' })).toBeTruthy();
    expect(screen.getByText('01:05')).toBeTruthy();
    expect(screen.getByText('1')).toBeTruthy();
    expect(screen.getByText(/Özet hazırlanıyor/)).toBeTruthy();
    expect(screen.getByText('sentence 0')).toBeTruthy(); // transcript stays visible

    serve({ type: 'summary.ready', sessionId: 's1', summary });
    expect(screen.getByText('The team agreed on the launch date.')).toBeTruthy();
    expect(within(screen.getByRole('table')).getByText('Ayşe')).toBeTruthy();
  });

  it('keeps stopping while waiting for session.started when Stop is pressed during socket setup', async () => {
    const h = harness();
    await renderApp(h);
    fireEvent.click(screen.getByRole('button', { name: 'Çeviriyi başlat' }));
    await waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));

    fireEvent.click(screen.getByRole('button', { name: 'Başlatmayı iptal et' }));
    act(() => ws().open());
    serve(startedMessage);

    expect(ws().jsonSent.map((m) => m.type)).toEqual(['session.start', 'session.end']);
    expect((screen.getByRole('button', { name: 'Bitiriliyor…' }) as HTMLButtonElement).disabled).toBe(true);
    serve(ended);
    expect(screen.getByRole('heading', { name: 'Toplantı tamamlandı' })).toBeTruthy();
  });

  it('ignores a re-share result that arrives after a newer meeting starts', async () => {
    const h = harness();
    const picker = deferred<null>();
    h.capture.reshareTab.mockReturnValueOnce(picker.promise);
    await startSession(h);
    fireEvent.click(screen.getByRole('button', { name: 'Sekme sesini paylaş' }));

    fireEvent.click(screen.getByRole('button', { name: 'Bitir ve özetle' }));
    serve(ended);
    fireEvent.click(screen.getByRole('button', { name: 'Yeni toplantı' }));
    fireEvent.click(screen.getByRole('button', { name: 'Çeviriyi başlat' }));
    await waitFor(() => expect(FakeWebSocket.instances).toHaveLength(2));
    act(() => ws().open());
    serve(startedMessage);
    await act(async () => picker.resolve(null));

    expect(screen.queryByText(/Yankıyı önlemek için kulaklık/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Sekme sesini paylaş' })).toBeTruthy();
  });

  it('resends Stop after a drop and keeps the UI stopping after an active snapshot', async () => {
    const h = harness();
    await startSessionWithFakeClock(h);
    fireEvent.click(screen.getByRole('button', { name: 'Bitir ve özetle' }));
    expect(ws().jsonSent.at(-1)).toEqual({ type: 'session.end' });

    act(() => ws().drop());
    act(() => vi.advanceTimersByTime(500));
    act(() => ws().open());
    expect(ws().jsonSent.map((m) => m.type)).toEqual(['session.resume']);
    serve({
      type: 'session.snapshot',
      sessionId: 's1',
      state: 'active',
      config: startedMessage.config,
      startedAt: startedMessage.startedAt,
      segments: [],
      partial: null,
      summaryStatus: 'not_started',
      services: realServices,
      downloads,
    });

    expect(ws().jsonSent.map((m) => m.type)).toEqual(['session.resume', 'session.end']);
    expect((screen.getByRole('button', { name: 'Bitiriliyor…' }) as HTMLButtonElement).disabled).toBe(true);
    expect(h.api.getSession).not.toHaveBeenCalled();
    serve(ended);
    expect(screen.getByRole('heading', { name: 'Toplantı tamamlandı' })).toBeTruthy();
  });

  it('summary failure → Retry summary → POST → result over WebSocket', async () => {
    const h = harness();
    await startSession(h);
    serve(final(0), ended, { type: 'summary.failed', sessionId: 's1', error: err('SUMMARY_TIMEOUT') });
    fireEvent.click(screen.getByRole('button', { name: 'Özeti tekrar oluştur' }));
    expect(h.api.requestSummary).toHaveBeenCalledWith('s1');
    expect(screen.getByText(/Özet hazırlanıyor/)).toBeTruthy();
    serve({ type: 'summary.ready', sessionId: 's1', summary });
    expect(screen.getByText('Launch on Dec 1')).toBeTruthy();
  });

  it('a failing POST puts the error back', async () => {
    const h = harness();
    await startSession(h);
    serve(final(0), ended, { type: 'summary.failed', sessionId: 's1', error: err('SUMMARY_FAILED') });
    h.api.requestSummary.mockRejectedValueOnce(
      new ApiError({ code: 'CONNECTION_LOST', message: 'Cannot reach the server.', retryable: true }, 0),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Özeti tekrar oluştur' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Özeti tekrar oluştur' })).toBeTruthy());
  });

  it('empty meeting', async () => {
    const h = harness();
    await startSession(h);
    serve({ ...ended, segmentCount: 0 }, { type: 'summary.failed', sessionId: 's1', error: err('TRANSCRIPT_EMPTY', false) });
    expect(screen.getAllByText('Özetlenecek konuşma yok').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Özeti tekrar oluştur' })).toBeNull();
  });

  it('"Start a new session" returns to the setup screen and closes the socket', async () => {
    const h = harness();
    await startSession(h);
    serve(final(0), ended);
    fireEvent.click(screen.getByRole('button', { name: 'Yeni toplantı' }));
    expect(screen.getByRole('button', { name: 'Çeviriyi başlat' })).toBeTruthy();
    expect(ws().closedWith).not.toBeNull();
    expect(screen.queryByText('sentence 0')).toBeNull();
  });

  it('polls the summary over REST every 3 s when the WebSocket is gone', async () => {
    vi.useFakeTimers();
    const h = harness();
    render(<App services={h.services} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Çeviriyi başlat' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    act(() => ws().open());
    serve(startedMessage, final(0), ended);
    h.api.getSummary.mockResolvedValueOnce({ status: 'pending' }).mockResolvedValue({ status: 'ready', summary });

    act(() => ws().drop()); // socket closed, summary still pending
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(h.api.getSummary).toHaveBeenCalledTimes(1); // immediate first poll
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(h.api.getSummary).toHaveBeenCalledTimes(2);
    expect(screen.getByText('The team agreed on the launch date.')).toBeTruthy();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(h.api.getSummary).toHaveBeenCalledTimes(2); // stopped polling when ready
  });

  it.each(['SESSION_ENDED', 'SESSION_NOT_FOUND', 'grace expired'])(
    'polls REST for the final session and summary when Stop cannot resume: %s',
    async (resumeOutcome) => {
      const h = harness();
      if (resumeOutcome === 'grace expired') {
        h.api.getConfig.mockResolvedValueOnce({ ...configResponse, limits: { ...configResponse.limits, resumeGraceMs: 0 } });
      }
      await startSessionWithFakeClock(h);
      serve(final(0));
      fireEvent.click(screen.getByRole('button', { name: 'Bitir ve özetle' }));
      const info = {
        sessionId: 's1', state: 'ended', config: startedMessage.config, startedAt: 'a', endedAt: 'b',
        durationMs: 5000, segmentCount: 1, summaryStatus: 'ready', downloads,
      };
      h.api.getSession
        .mockResolvedValueOnce({ ...info, state: 'ending', endedAt: null, summaryStatus: 'not_started' })
        .mockResolvedValue(info);
      h.api.getSummary.mockResolvedValue({ status: 'ready', summary });
      act(() => ws().drop());
      if (resumeOutcome !== 'grace expired') {
        act(() => vi.advanceTimersByTime(500));
        act(() => ws().open());
        serve({ type: 'error', fatal: true, error: err(resumeOutcome, false) });
        act(() => ws().drop(1008));
      }

      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(h.api.getSession).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('button', { name: 'Bitiriliyor…' })).toBeTruthy();

      await act(async () => vi.advanceTimersByTimeAsync(3000));
      expect(h.api.getSession).toHaveBeenCalledTimes(2);
      expect(screen.getByRole('heading', { name: 'Toplantı tamamlandı' })).toBeTruthy();
      expect(h.api.getSummary).toHaveBeenCalledWith('s1');
      expect(screen.getByText('The team agreed on the launch date.')).toBeTruthy();
    },
  );

  it('offers a new session if REST confirms that a stopped meeting was lost', async () => {
    const h = harness();
    await startSessionWithFakeClock(h);
    serve(final(0));
    fireEvent.click(screen.getByRole('button', { name: 'Bitir ve özetle' }));
    h.api.getSession.mockRejectedValue(new ApiError(err('NOT_FOUND', false), 404));
    act(() => ws().drop());
    act(() => vi.advanceTimersByTime(500));
    act(() => ws().open());
    serve({ type: 'error', fatal: true, error: err('SESSION_NOT_FOUND', false) });
    act(() => ws().drop(1008));
    await act(async () => vi.advanceTimersByTimeAsync(3000));

    expect(h.api.getSession).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Sunucudaki oturuma ulaşılamadı')).toBeTruthy();
    expect(screen.getByText('sentence 0')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Yeni toplantı' }).length).toBeGreaterThan(0);
  });
});

describe('App: config', () => {
  it('shows an error with Try again if /api/config fails', async () => {
    const h = harness();
    h.api.getConfig.mockRejectedValueOnce(
      new ApiError({ code: 'CONNECTION_LOST', message: 'Cannot reach the server.', retryable: true }, 0),
    );
    render(<App services={h.services} />);
    await screen.findByText('Sunucuya ulaşılamadı');
    fireEvent.click(screen.getByRole('button', { name: 'Tekrar dene' }));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Çeviriyi başlat' }) as HTMLButtonElement).disabled).toBe(false));
  });

  it('non-Chromium browsers can start mic-only', async () => {
    const h = harness({ browser: { chromium: false, canCaptureMic: true, canCaptureTab: false, secureContext: true } });
    await renderApp(h);
    fireEvent.click(screen.getByRole('button', { name: 'Çeviriyi başlat' }));
    await waitFor(() => expect(h.capture.start).toHaveBeenCalledWith({ mic: true, tab: false }));
  });
});
