// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MeetingNotes } from '@p01/shared';
import { App } from '../src/panel/App';
import { NotesView } from '../src/panel/NotesView';
import { StartCard, pendingAction, type StartCardProps } from '../src/panel/StartCard';
import { TranscriptRow } from '../src/panel/TranscriptRow';
import { buildSpeakerViews } from '../src/panel/speakers';
import { requestMicrophone } from '../src/permissions/mic';
import type { ClickOutcome, PanelEvent, PanelPortMessage } from '../src/messages';
import { loadSettings } from '../src/settings';

(globalThis as unknown as Record<string, unknown>)['IS_REACT_ACT_ENVIRONMENT'] = true;
const noop = () => undefined;
const base: StartCardProps = {
  outcome: null, micPerm: 'prompt', notice: { version: 'v1', text: 'Kayıt yapılıyor.' } as never, informed: false, copied: false,
  busy: false, popupOpen: false, auth: null,
  onInformed: noop, onCopy: noop, onConfirmConsent: noop, onGrantMic: noop, onTabOnly: noop, onRetry: noop, onPair: noop,
};
const html = (o: ClickOutcome | null, extra: Partial<StartCardProps> = {}) => renderToStaticMarkup(<StartCard {...base} outcome={o} {...extra} />);

describe('StartCard: exactly one clear action per first-run state', () => {
  it('maps outcomes to one action', () => {
    expect(pendingAction({ kind: 'login_needed', tabId: 1 })).toBe('login');
    expect(pendingAction({ kind: 'started' })).toBeNull();
    expect(pendingAction(null)).toBeNull();
  });
  it('login', () => expect(html({ kind: 'login_needed', tabId: 1 })).toContain('Giriş sayfasını aç'));
  it('consent', () => {
    const h = html({ kind: 'consent_needed', tabId: 1 });
    expect(h).toContain('Onayla ve başlat');
    expect(h).toContain('disabled');
  });
  it('mic: grant-and-start plus the tab-only alternative', () => {
    const h = html({ kind: 'mic_needed', tabId: 1 });
    expect(h).toContain('Mikrofon izni ver ve başlat');
    expect(h).toContain('Yalnızca toplantı sesiyle başlat');
    expect(html({ kind: 'mic_needed', tabId: 1 }, { popupOpen: true })).toContain('İzin penceresi açıldı');
  });
  it('server down', () => {
    const h = html({ kind: 'server_down', tabId: 1 });
    expect(h).toContain('Minuvo sunucusu çalışmıyor — scripts\\start.cmd ile başlatın');
    expect(h).toContain('Tekrar dene');
  });
  it('nothing for started / panel_only', () => {
    expect(html({ kind: 'started' })).toBe('');
    expect(html({ kind: 'panel_only' })).toBe('');
  });
});

describe('requestMicrophone', () => {
  const stream = (stopped: string[]) => ({ getTracks: () => [{ stop: () => void stopped.push('t') }] });
  it('granted: stops the probe tracks', async () => {
    const stopped: string[] = [];
    expect(await requestMicrophone({ getUserMedia: async () => stream(stopped), queryState: async () => 'granted' })).toBe('granted');
    expect(stopped).toEqual(['t']);
  });
  const reject = (name: string) => async () => { throw Object.assign(new Error('x'), { name }); };
  it('user pressed Block: denied', async () => {
    expect(await requestMicrophone({ getUserMedia: reject('NotAllowedError'), queryState: async () => 'denied' })).toBe('denied');
  });
  it('rejected while still undecided (prompt cannot show): blocked -> popup fallback', async () => {
    expect(await requestMicrophone({ getUserMedia: reject('NotAllowedError'), queryState: async () => 'prompt' })).toBe('blocked');
    expect(await requestMicrophone({ getUserMedia: reject('NotAllowedError'), queryState: async () => null })).toBe('blocked');
  });
  it('no device: denied (tab audio only)', async () => {
    expect(await requestMicrophone({ getUserMedia: reject('NotFoundError'), queryState: async () => 'prompt' })).toBe('denied');
  });
});

describe('transcript and notes rendering', () => {
  it('shows the translation under the original, and a failure hint', () => {
    const row = { id: 'a', index: 0, text: 'Merhaba', final: true, revision: 1, translation: { text: 'Hello', status: 'done' as const } };
    const h = renderToStaticMarkup(<TranscriptRow row={row} speaker={null} />);
    expect(h.indexOf('Merhaba')).toBeLessThan(h.indexOf('Hello'));
    expect(renderToStaticMarkup(<TranscriptRow row={{ ...row, translation: { text: null, status: 'failed' } }} speaker={null} />)).toContain('Çeviri alınamadı');
  });
  const notes = {
    language: 'tr', title: 'Plan', overview: 'Özet', keyPoints: [], openQuestions: [],
    decisions: [{ text: 'Cuma yayına çıkılacak' }],
    actionItems: [{ owner: 'Ali', task: 'Testleri çalıştır', due: 'Cuma', ownerSpeakerId: 'spk-1' }, { owner: null, task: 'Not al', due: null }],
  } as unknown as MeetingNotes;
  it('highlights decisions and action items, owner by the current speaker name', () => {
    const views = buildSpeakerViews([{ id: 'spk-1', ordinal: 1, label: 'Speaker 1', displayName: 'Ayşe', origin: 'manual', mergedInto: null }]);
    const h = renderToStaticMarkup(<NotesView notes={notes} speakers={views} />);
    expect(h).toContain('Kararlar');
    expect(h).toContain('<strong class="owner">Ayşe</strong>');
    expect(h).toContain('Testleri çalıştır');
    expect(h).toContain('class="due"');
    expect(h).toContain('Not al');
  });
});

/* ---- App with a fake chrome ---- */

type Listener = (m: PanelPortMessage) => void;
function setupChrome(opts: { outcome: ClickOutcome | null; micGrant?: 'grant' | 'deny' | 'reject' | 'reject-denied'; events?: PanelEvent[] }) {
  const sent: Array<Record<string, unknown>> = [];
  const store: Record<string, unknown> = {};
  const windows: Array<Record<string, unknown>> = [];
  let outcome = opts.outcome;
  let permState: 'granted' | 'prompt' | 'denied' = 'prompt';
  const g = globalThis as unknown as Record<string, unknown>;
  g['chrome'] = {
    runtime: {
      getURL: (p: string) => `chrome-extension://id/${p}`,
      connect: () => {
        const l: Listener[] = [];
        setTimeout(() => l.forEach((f) => f({ type: 'replay', events: opts.events ?? [] })), 0);
        return { postMessage: noop, disconnect: noop, onMessage: { addListener: (f: Listener) => void l.push(f) }, onDisconnect: { addListener: noop } };
      },
      sendMessage: async (m: Record<string, unknown>) => {
        sent.push(m);
        if (m['type'] === 'start.outcome') return outcome;
        if (m['type'] === 'auth.status') return { hasToken: true, pairing: null };
        if (m['type'] === 'start.continue') return (outcome = { kind: 'started', ...(m['mic'] === 'off' ? { micOff: 'chosen' } : {}) } as ClickOutcome);
        return { ok: true };
      },
    },
    tabs: { query: async () => [{ id: 7, url: 'https://meet.google.com/abc-defg-hij' }], sendMessage: async () => null },
    storage: {
      local: {
        get: async (k: string) => ({ [k]: store[k] }),
        set: async (i: Record<string, unknown>) => void Object.assign(store, i),
      },
    },
    windows: { create: async (p: Record<string, unknown>) => void windows.push(p) },
  };
  Object.defineProperty(navigator, 'permissions', {
    configurable: true,
    value: { query: async () => ({ get state() { return permState; }, onchange: null }) },
  });
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: async () => {
        if (opts.micGrant === 'deny' || opts.micGrant === 'reject-denied') { permState = 'denied'; throw Object.assign(new Error('d'), { name: 'NotAllowedError' }); }
        if (opts.micGrant === 'reject') throw Object.assign(new Error('d'), { name: 'NotAllowedError' });
        permState = 'granted';
        return { getTracks: () => [{ stop: noop }] };
      },
    },
  });
  vi.stubGlobal('fetch', async (url: string) => ({
    json: async () => (String(url).includes('notice') ? { version: 'v1', text: 'Kayıt yapılıyor.' } : { defaults: { sourceLanguage: 'tr', targetLanguage: 'en' }, features: {} }),
  }));
  return { sent, store, windows };
}

async function mount(): Promise<void> {
  await act(async () => {
    render(<App />);
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 40));
  });
}

describe('App (fake chrome)', () => {
  beforeEach(() => vi.useRealTimers());
  afterEach(() => cleanup());

  it('mic_needed: one button grants in the panel and the start continues by itself', async () => {
    const h = setupChrome({ outcome: { kind: 'mic_needed', tabId: 7 }, micGrant: 'grant' });
    await mount();
    const btn = screen.getByText('Mikrofon izni ver ve başlat');
    await act(async () => fireEvent.click(btn));
    await waitFor(() => expect(h.sent.some((m) => m['type'] === 'start.continue')).toBe(true));
    expect(h.sent.find((m) => m['type'] === 'start.continue')).toEqual({ type: 'start.continue', tabId: 7, mic: 'granted' });
    expect(h.store['micGranted']).toBe(true);
    expect(h.windows).toEqual([]);
  });

  it('mic denied in the panel: continues with tab audio only', async () => {
    const h = setupChrome({ outcome: { kind: 'mic_needed', tabId: 7 }, micGrant: 'deny' });
    await mount();
    await act(async () => fireEvent.click(screen.getByText('Mikrofon izni ver ve başlat')));
    await waitFor(() => expect(h.sent.find((m) => m['type'] === 'start.continue')).toEqual({ type: 'start.continue', tabId: 7, mic: 'denied' }));
    expect(h.store['micGranted']).toBe(false);
  });

  it('prompt cannot show in the panel: opens the small popup window, not a tab, and does not continue itself', async () => {
    const h = setupChrome({ outcome: { kind: 'mic_needed', tabId: 7 }, micGrant: 'reject' });
    await mount();
    await act(async () => fireEvent.click(screen.getByText('Mikrofon izni ver ve başlat')));
    await waitFor(() => expect(h.windows).toHaveLength(1));
    expect(h.windows[0]).toMatchObject({ type: 'popup', width: 420, height: 320, url: 'chrome-extension://id/permissions.html' });
    expect(h.sent.some((m) => m['type'] === 'start.continue')).toBe(false);
  });

  it('"only the meeting audio" button continues with mic off', async () => {
    const h = setupChrome({ outcome: { kind: 'mic_needed', tabId: 7 } });
    await mount();
    await act(async () => fireEvent.click(screen.getByText('Yalnızca toplantı sesiyle başlat')));
    await waitFor(() => expect(h.sent.find((m) => m['type'] === 'start.continue')).toEqual({ type: 'start.continue', tabId: 7, mic: 'off' }));
  });

  it('consent: confirm saves the notice version, then continues', async () => {
    const h = setupChrome({ outcome: { kind: 'consent_needed', tabId: 7 } });
    await mount();
    const btn = screen.getByText('Onayla ve başlat');
    await act(async () => fireEvent.click(screen.getByRole('checkbox', { name: /Anladım/ })));
    await act(async () => fireEvent.click(btn));
    await waitFor(() => expect(h.sent.some((m) => m['type'] === 'start.continue')).toBe(true));
    expect((await loadSettings(chrome.storage.local)).consentVersion).toBe('v1');
  });

  it('server down: retry sends start.continue', async () => {
    const h = setupChrome({ outcome: { kind: 'server_down', tabId: 7 } });
    await mount();
    await act(async () => fireEvent.click(screen.getByText('Tekrar dene')));
    await waitFor(() => expect(h.sent.some((m) => m['type'] === 'start.continue')).toBe(true));
  });

  const live: PanelEvent[] = [
    { kind: 'phase', phase: 'live' },
    { kind: 'server', msg: { type: 'session.started', sessionId: 'abc', config: { sourceLanguage: 'tr', targetLanguage: 'en', bidirectional: true }, downloads: { markdown: '/m', text: '/t', notes: '/n' } } as never },
  ];

  it('stop asks "Toplantıyı bitir?" before ending', async () => {
    const h = setupChrome({ outcome: { kind: 'started' }, events: live });
    await mount();
    await act(async () => fireEvent.click(screen.getByText('Durdur')));
    expect(screen.getByText('Toplantıyı bitir?')).toBeTruthy();
    expect(h.sent.some((m) => m['type'] === 'capture.stop')).toBe(false);
    await act(async () => fireEvent.click(screen.getByText('Evet, bitir')));
    expect(h.sent.some((m) => m['type'] === 'capture.stop')).toBe(true);
  });

  it('after the end: speaker pass text, then notes with download links and the web page link', async () => {
    const ended: PanelEvent[] = [
      ...live,
      { kind: 'server', msg: { type: 'session.ended', downloads: { markdown: '/m', text: '/t', notes: '/n' }, notes: { variants: [{ language: 'tr', status: 'pending' }], speakerPass: 'running' } } as never },
      { kind: 'phase', phase: 'ended' },
    ];
    setupChrome({ outcome: { kind: 'started' }, events: ended });
    await mount();
    expect(screen.getByText('Konuşmacılar düzeltiliyor…')).toBeTruthy();
    expect(screen.getByText("Minuvo'da aç").getAttribute('href')).toBe('http://127.0.0.1:8787/app/meeting/abc');
    expect(screen.getByText('Döküm (.md)').getAttribute('download')).not.toBeNull();
  });
});
