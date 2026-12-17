import { describe, expect, it } from 'vitest';
import { BackgroundController } from '../src/background/controller';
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
    expect(await c.onActionClick(MEET)).toEqual({ kind: 'login_needed' });
    expect(log.calls).toContain('tab.create:http://127.0.0.1:8787/login?next=/app');
    expect(log.calls).not.toContain('send:offscreen.start');
    expect(c.loginPending).toBe(true);
  });

  it('first run or changed notice version: asks again instead of starting', async () => {
    const first = new BackgroundController(fakeBackground(new CallLog()).deps);
    expect(await first.onActionClick(MEET)).toEqual({ kind: 'consent_needed' });
    const log = new CallLog();
    const changed = new BackgroundController(fakeBackground(log, { settings: REMEMBERED, noticeVersion: '2027-01-01.1' }).deps);
    expect(await changed.onActionClick(MEET)).toEqual({ kind: 'consent_needed' });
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
