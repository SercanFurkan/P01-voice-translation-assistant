import { describe, expect, it } from 'vitest';
import { BackgroundController, type BackgroundDeps } from '../src/background/controller';
import type { CaptureOptions } from '../src/messages';
import { CallLog, fakeBackground } from './fakes';

const OPTS: CaptureOptions = {
  mic: true,
  sourceLanguage: 'tr',
  targetLanguage: 'en',
  consent: { noticeVersion: '2026-12-02.1', method: 'user_confirmed', confirmedAt: '2026-12-02T10:00:00.000Z' },
};

describe('BackgroundController', () => {
  it('gesture → stream id → offscreen document → offscreen.start with the token', async () => {
    const log = new CallLog();
    const { deps, sent } = fakeBackground(log);
    const c = new BackgroundController(deps);
    expect(await c.start(7, OPTS)).toEqual({ ok: true });
    expect(log.calls).toEqual(['streamId:7', 'offscreen.create', 'send:offscreen.start']);
    expect(sent[0]).toEqual({ target: 'offscreen', type: 'offscreen.start', streamId: 'stream-123', token: 'tok-abc', options: OPTS });
    expect(c.captureTabId).toBe(7);
  });

  it('creates the offscreen document only once across meetings', async () => {
    const log = new CallLog();
    const c = new BackgroundController(fakeBackground(log).deps);
    await c.start(7, OPTS);
    await c.stop();
    await c.start(8, OPTS);
    expect(log.calls.filter((x) => x === 'offscreen.create')).toHaveLength(1);
  });

  it('rejects a second start while capturing', async () => {
    const c = new BackgroundController(fakeBackground(new CallLog()).deps);
    await c.start(7, OPTS);
    expect(await c.start(7, OPTS)).toMatchObject({ ok: false, error: 'ALREADY_RUNNING' });
  });

  it('tab capture failure: clear error, no offscreen document, no session', async () => {
    const log = new CallLog();
    const c = new BackgroundController(fakeBackground(log, { captureFails: true }).deps);
    const res = await c.start(7, OPTS);
    expect(res).toMatchObject({ ok: false, error: 'TAB_CAPTURE_FAILED' });
    expect(log.calls).toEqual(['streamId:7']);
    expect(c.captureTabId).toBeNull();
  });

  it('no token: asks to log in or pair, nothing started', async () => {
    const log = new CallLog();
    const c = new BackgroundController(fakeBackground(log, { token: null }).deps);
    expect(await c.start(7, OPTS)).toMatchObject({ ok: false, error: 'NO_TOKEN' });
    expect(log.calls).not.toContain('send:offscreen.start');
  });

  it('refuses non-meeting tabs', async () => {
    const log = new CallLog();
    const c = new BackgroundController(fakeBackground(log, { url: 'https://example.com/' }).deps);
    expect(await c.start(7, OPTS)).toMatchObject({ ok: false, error: 'NOT_MEETING_TAB' });
    expect(log.calls).toEqual([]);
  });

  it('enables the side panel only on meeting tabs', async () => {
    const { deps, panelOptions } = fakeBackground(new CallLog());
    const c = new BackgroundController(deps);
    await c.onTabUrl(1, 'https://meet.google.com/abc-defg-hij');
    await c.onTabUrl(2, 'https://www.google.com/');
    await c.onTabUrl(3, 'https://teams.microsoft.com/v2/');
    await c.onTabUrl(4, undefined);
    expect(panelOptions).toEqual([
      { tabId: 1, enabled: true },
      { tabId: 2, enabled: false },
      { tabId: 3, enabled: true },
      { tabId: 4, enabled: false },
    ]);
  });

  it('closing the tab or leaving the call stops the capture', async () => {
    const log = new CallLog();
    const c = new BackgroundController(fakeBackground(log).deps);
    await c.start(7, OPTS);
    await c.onTabRemoved(99);
    expect(log.calls).not.toContain('send:offscreen.stop');
    await c.onTabRemoved(7);
    expect(log.calls).toContain('send:offscreen.stop');

    const log2 = new CallLog();
    const c2 = new BackgroundController(fakeBackground(log2).deps);
    await c2.start(7, OPTS);
    await c2.onTabUrl(7, 'https://meet.google.com/landing');
    expect(log2.calls).toContain('send:offscreen.stop');
  });
});

describe('one-click start (action click / Alt+M)', () => {
  const REMEMBERED = { sourceLanguage: 'en', targetLanguage: 'tr', bidirectional: true, mic: false, consentVersion: '2026-12-02.1' };
  const MEET = { id: 7, url: 'https://meet.google.com/abc-defg-hij' };

  it('meeting tab: panel opens first, then starts with remembered settings and automatic consent', async () => {
    const log = new CallLog();
    const { deps, sent } = fakeBackground(log, { settings: REMEMBERED });
    const c = new BackgroundController(deps);
    expect(await c.onActionClick(MEET)).toEqual({ kind: 'started' });
    expect(log.calls[0]).toBe('panel.open:7');
    expect(sent[0]).toMatchObject({
      type: 'offscreen.start',
      options: {
        mic: false,
        sourceLanguage: 'en',
        targetLanguage: 'tr',
        consent: { noticeVersion: '2026-12-02.1', method: 'user_confirmed', confirmedAt: '2026-12-17T10:00:00.000Z' },
      },
    });
  });

  it('non-meeting tab: only opens the panel', async () => {
    const log = new CallLog();
    const c = new BackgroundController(fakeBackground(log, { settings: REMEMBERED }).deps);
    expect(await c.onActionClick({ id: 3, url: 'https://example.com/' })).toEqual({ kind: 'panel_only' });
    expect(log.calls).toEqual(['panel.open:3']);
  });

  it('already capturing: only opens the panel', async () => {
    const log = new CallLog();
    const c = new BackgroundController(fakeBackground(log, { settings: REMEMBERED }).deps);
    await c.onActionClick(MEET);
    log.calls.length = 0;
    expect(await c.onActionClick(MEET)).toEqual({ kind: 'panel_only' });
    expect(log.calls).toEqual(['panel.open:7']);
  });

  it('no token: opens the login tab, nothing starts, waits for the login', async () => {
    const log = new CallLog();
    const c = new BackgroundController(fakeBackground(log, { token: null, settings: REMEMBERED }).deps);
    expect(await c.onActionClick(MEET)).toEqual({ kind: 'login_needed', tabId: 7 });
    expect(log.calls).toContain('tab.create:http://127.0.0.1:8787/login?next=/app');
    expect(log.calls).not.toContain('send:offscreen.start');
    expect(c.loginPending).toBe(true);
  });

  it('first run or changed notice version: asks again instead of starting', async () => {
    const first = new BackgroundController(fakeBackground(new CallLog()).deps);
    expect(await first.onActionClick(MEET)).toEqual({ kind: 'consent_needed', tabId: 7 });
    const log = new CallLog();
    const changed = new BackgroundController(fakeBackground(log, { settings: REMEMBERED, noticeVersion: '2027-01-01.1' }).deps);
    expect(await changed.onActionClick(MEET)).toEqual({ kind: 'consent_needed', tabId: 7 });
    expect(log.calls).not.toContain('send:offscreen.start');
  });

  it('maps the activeTab error to the Turkish hint, without technical text', async () => {
    const c = new BackgroundController(fakeBackground(new CallLog(), { settings: REMEMBERED, captureFails: true }).deps);
    const out = await c.onActionClick(MEET);
    expect(out).toMatchObject({ kind: 'error', error: 'TAB_CAPTURE_FAILED' });
    expect((out as { message: string }).message).toBe(
      'Bu sekmede Minuvo simgesine (veya Alt+M) bir kez tıklayın — sayfa yenilenince Chrome izni sıfırlar.',
    );
  });
});


describe('first-run states continue by themselves (pendingStart)', () => {
  const REMEMBERED = { sourceLanguage: 'tr', targetLanguage: 'en', bidirectional: true, mic: true, consentVersion: '2026-12-02.1' };
  const MEET = { id: 7, url: 'https://meet.google.com/abc-defg-hij' };
  const withDeps = (log: CallLog, o: Parameters<typeof fakeBackground>[1], extra: Partial<BackgroundDeps>) => {
    const fb = fakeBackground(log, o);
    return { ...fb, deps: { ...fb.deps, ...extra } as BackgroundDeps };
  };

  it('mic still to be asked: mic_needed, nothing started, tab stays pending; granting continues without a new click', async () => {
    const log = new CallLog();
    const { deps, sent } = withDeps(log, { settings: REMEMBERED }, { micState: async () => 'prompt' });
    const c = new BackgroundController(deps);
    expect(await c.onActionClick(MEET)).toEqual({ kind: 'mic_needed', tabId: 7 });
    expect(c.pendingTabId).toBe(7);
    expect(sent).toEqual([]);
    expect(await c.continueStart(undefined, 'granted')).toEqual({ kind: 'started' });
    expect(sent[0]).toMatchObject({ type: 'offscreen.start', options: { mic: true } });
    expect(c.pendingTabId).toBeNull();
  });

  it('mic granted already: starts with the mic, no prompt step', async () => {
    const { deps, sent } = withDeps(new CallLog(), { settings: REMEMBERED }, { micState: async () => 'granted' });
    expect(await new BackgroundController(deps).onActionClick(MEET)).toEqual({ kind: 'started' });
    expect(sent[0]).toMatchObject({ options: { mic: true } });
  });

  it('mic denied: starts with tab audio only and says so', async () => {
    const { deps, sent } = withDeps(new CallLog(), { settings: REMEMBERED }, { micState: async () => 'denied' });
    expect(await new BackgroundController(deps).onActionClick(MEET)).toEqual({ kind: 'started', micOff: 'denied' });
    expect(sent[0]).toMatchObject({ options: { mic: false } });
  });

  it('"only the meeting audio" button: starts without the mic for this start only', async () => {
    const { deps, sent } = withDeps(new CallLog(), { settings: REMEMBERED }, { micState: async () => 'prompt' });
    const c = new BackgroundController(deps);
    await c.onActionClick(MEET);
    expect(await c.continueStart(7, 'off')).toEqual({ kind: 'started', micOff: 'chosen' });
    expect(sent[0]).toMatchObject({ options: { mic: false } });
  });

  it('mic setting off: the mic state is never consulted', async () => {
    let asked = 0;
    const { deps } = withDeps(new CallLog(), { settings: { ...REMEMBERED, mic: false } }, { micState: async () => (asked++, 'prompt') });
    expect(await new BackgroundController(deps).onActionClick(MEET)).toEqual({ kind: 'started' });
    expect(asked).toBe(0);
  });

  it('server down: server_down (no login tab for a missing token), retry works once it is up', async () => {
    const log = new CallLog();
    let up = false;
    const fb = fakeBackground(log, { token: null, settings: REMEMBERED });
    const deps: BackgroundDeps = { ...fb.deps, fetchNoticeVersion: async () => (up ? '2026-12-02.1' : null) };
    const c = new BackgroundController(deps);
    expect(await c.onActionClick(MEET)).toEqual({ kind: 'server_down', tabId: 7 });
    expect(log.calls.some((x) => x.startsWith('tab.create'))).toBe(false);
    up = true;
    expect(await c.continueStart()).toMatchObject({ kind: 'login_needed' });
  });

  it('server down with a stored token: server_down, then started after a retry', async () => {
    let up = false;
    const fb = fakeBackground(new CallLog(), { settings: REMEMBERED });
    const c = new BackgroundController({ ...fb.deps, fetchNoticeVersion: async () => (up ? '2026-12-02.1' : null) });
    expect(await c.onActionClick(MEET)).toEqual({ kind: 'server_down', tabId: 7 });
    up = true;
    expect(await c.continueStart()).toEqual({ kind: 'started' });
  });

  it('consent: the panel saves it, then continue starts the same tab', async () => {
    const { deps, store, sent } = fakeBackground(new CallLog(), { settings: { ...REMEMBERED, consentVersion: null } });
    const c = new BackgroundController(deps);
    expect(await c.onActionClick(MEET)).toEqual({ kind: 'consent_needed', tabId: 7 });
    store['settings'] = { ...REMEMBERED };
    expect(await c.continueStart(7)).toEqual({ kind: 'started' });
    expect(sent).toHaveLength(1);
  });

  it('login: the pending start continues by itself when the token shows up', async () => {
    const log = new CallLog();
    let token: string | null = null;
    const timers: Array<() => void> = [];
    const fb = fakeBackground(log, { settings: REMEMBERED });
    const deps: BackgroundDeps = { ...fb.deps, tokens: { getToken: async () => token }, setTimeout: (fn) => void timers.push(fn) };
    const c = new BackgroundController(deps);
    expect(await c.onActionClick(MEET)).toEqual({ kind: 'login_needed', tabId: 7 });
    token = 'tok-new';
    timers.shift()!();
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(log.calls).toContain('send:offscreen.start');
    expect(c.lastOutcome).toEqual({ kind: 'started' });
  });

  it('continue after the tab left the meeting, or without a pending tab: nothing starts', async () => {
    const fb = fakeBackground(new CallLog(), { settings: REMEMBERED, url: 'https://example.com/' });
    const c = new BackgroundController(fb.deps);
    expect(await c.continueStart()).toEqual({ kind: 'panel_only' });
    expect(await c.continueStart(7)).toEqual({ kind: 'panel_only' });
    expect(fb.sent).toEqual([]);
  });

  it('closing or navigating the pending tab drops the pending start', async () => {
    const mk = () => new BackgroundController({ ...fakeBackground(new CallLog(), { settings: REMEMBERED }).deps, micState: async () => 'prompt' });
    const a = mk();
    await a.onActionClick(MEET);
    await a.onTabRemoved(7);
    expect(a.pendingTabId).toBeNull();
    const b = mk();
    await b.onActionClick(MEET);
    await b.onTabUrl(7, 'https://www.google.com/');
    expect(b.pendingTabId).toBeNull();
  });

  it('tab capture failure ends the pending state with the Turkish hint', async () => {
    const c = new BackgroundController(fakeBackground(new CallLog(), { settings: REMEMBERED, captureFails: true }).deps);
    expect(await c.onActionClick(MEET)).toMatchObject({ kind: 'error', error: 'TAB_CAPTURE_FAILED' });
    expect(c.pendingTabId).toBeNull();
  });
});

describe('web page follows the live session', () => {
  const REMEMBERED = { sourceLanguage: 'tr', targetLanguage: 'en', bidirectional: true, mic: false, consentVersion: '2026-12-02.1' };
  const MEET = { id: 7, url: 'https://meet.google.com/abc-defg-hij' };
  function harness(settings: Record<string, unknown>) {
    const log = new CallLog();
    const fb = fakeBackground(log, { settings });
    const created: Array<{ url: string; active?: boolean }> = [];
    let emit: (m: unknown) => void = () => undefined;
    let disconnected = 0;
    const deps: BackgroundDeps = {
      ...fb.deps,
      tabs: { ...fb.deps.tabs, create: async (p) => void created.push(p) },
      connectPanelPort: () => ({
        onMessage: { addListener: (cb) => void (emit = cb) },
        onDisconnect: { addListener: () => undefined },
        disconnect: () => void disconnected++,
      }),
    };
    return { c: new BackgroundController(deps), created, emit: (m: unknown) => emit(m), disconnected: () => disconnected };
  }
  const started = (id: string) => ({ type: 'event', event: { kind: 'server', msg: { type: 'session.started', sessionId: id } } });
  const tick = () => new Promise((r) => setTimeout(r, 0));

  it('opens /app/meeting/<id> in a background tab once per session', async () => {
    const h = harness(REMEMBERED);
    await h.c.onActionClick(MEET);
    h.emit(started('abc 1'));
    h.emit(started('abc 1'));
    await tick();
    expect(h.created).toEqual([{ url: 'http://127.0.0.1:8787/app/meeting/abc%201', active: false }]);
    h.emit({ type: 'replay', events: [started('abc 1').event, started('s2').event] });
    await tick();
    expect(h.created.map((x) => x.url)).toEqual(['http://127.0.0.1:8787/app/meeting/abc%201', 'http://127.0.0.1:8787/app/meeting/s2']);
  });

  it('does nothing when the setting is off', async () => {
    const h = harness({ ...REMEMBERED, openAppPage: false });
    await h.c.onActionClick(MEET);
    h.emit(started('s1'));
    await tick();
    expect(h.created).toEqual([]);
  });

  it('drops the feed when the capture finishes', async () => {
    const h = harness(REMEMBERED);
    await h.c.onActionClick(MEET);
    h.c.onCaptureFinished();
    expect(h.disconnected()).toBe(1);
  });
});

describe('toolbar icon = Alt+M (same onActionClick path)', () => {
  const REMEMBERED = { sourceLanguage: 'en', targetLanguage: 'tr', bidirectional: true, mic: false, consentVersion: '2026-12-02.1' };
  const MEET = { id: 7, url: 'https://meet.google.com/abc-defg-hij' };

  it('(a) panel already open with a pending start: clicking the icon again continues the start', async () => {
    const log = new CallLog();
    const { deps, sent, store } = fakeBackground(log, { settings: { ...REMEMBERED, consentVersion: 'old' } });
    const c = new BackgroundController(deps);
    expect(await c.onActionClick(MEET)).toEqual({ kind: 'consent_needed', tabId: 7 });
    expect(c.pendingTabId).toBe(7);
    store.settings = REMEMBERED; // consent confirmed elsewhere; panel still open
    expect(await c.onActionClick(MEET)).toEqual({ kind: 'started' });
    expect(sent.filter((m) => (m as { type: string }).type === 'offscreen.start')).toHaveLength(1);
    expect(log.calls.filter((x) => x === 'panel.open:7')).toHaveLength(2);
  });

  it('(b) after a meeting ended in that tab a new click starts a new meeting', async () => {
    const log = new CallLog();
    const { deps, sent } = fakeBackground(log, { settings: REMEMBERED });
    const c = new BackgroundController(deps);
    expect(await c.onActionClick(MEET)).toEqual({ kind: 'started' });
    c.onCaptureFinished(); // session ended on its own (offscreen reports it)
    expect(await c.onActionClick(MEET)).toEqual({ kind: 'started' });
    await c.stop();
    expect(await c.onActionClick(MEET)).toEqual({ kind: 'started' });
    expect(sent.filter((m) => (m as { type: string }).type === 'offscreen.start')).toHaveLength(3);
  });

  it('(c) service worker was asleep: a click starts from scratch, and Stop still reaches a running capture', async () => {
    const log = new CallLog();
    const { deps, sent } = fakeBackground(log, { settings: REMEMBERED });
    await new BackgroundController(deps).onActionClick(MEET); // capture runs in the offscreen document
    const woken = new BackgroundController(deps); // fresh in-memory state
    expect(woken.captureTabId).toBeNull();
    await woken.stop();
    expect(sent.filter((m) => (m as { type: string }).type === 'offscreen.stop')).toHaveLength(1);
    expect(await woken.onActionClick(MEET)).toEqual({ kind: 'started' });
  });

  it('a panel disabled as the last way to close it is enabled again by the next click', async () => {
    const { deps, panelOptions } = fakeBackground(new CallLog(), { settings: REMEMBERED });
    const c = new BackgroundController(deps);
    await c.disablePanel(7);
    expect(panelOptions).toEqual([{ tabId: 7, enabled: false }]);
    await c.onActionClick(MEET);
    expect(panelOptions[1]).toEqual({ tabId: 7, enabled: true });
  });
});
