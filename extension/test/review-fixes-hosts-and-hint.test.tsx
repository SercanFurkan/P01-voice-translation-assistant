// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { meetingPlatform } from '../src/meeting-tabs';
import { ALL_ADAPTERS } from '../src/meet/platforms';
import { MeetIndicator } from '../src/panel/MeetIndicator';
import { RELOAD_HINT, describeMeetStatus } from '../src/panel/meet-status';

/* ---- manifest, URLs and platforms stay in step ---- */

type Manifest = { host_permissions: string[]; content_scripts: Array<{ matches: string[] }> };
const manifest = JSON.parse(readFileSync(join(__dirname, '..', 'public', 'manifest.json'), 'utf8')) as Manifest;

/** Chrome match pattern (https only here) -> predicate. */
function matcher(pattern: string): (url: string) => boolean {
  const m = /^https:\/\/([^/]+)(\/.*)$/.exec(pattern);
  if (!m) return () => false;
  const host = m[1]!;
  const path = m[2]!;
  const hostRe = host.startsWith('*.')
    ? new RegExp(`^(?:[^.]+\\.)*${host.slice(2).replace(/\./g, '\\.')}$`)
    : new RegExp(`^${host.replace(/\./g, '\\.')}$`);
  const pathRe = new RegExp(`^${path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
  return (url) => {
    const u = new URL(url);
    return u.protocol === 'https:' && hostRe.test(u.hostname) && pathRe.test(u.pathname + u.search);
  };
}
const matchesAny = (patterns: string[], url: string) => patterns.some((p) => matcher(p)(url));

const CALL_URLS: Array<[string, 'meet' | 'teams' | 'zoom']> = [
  ['https://meet.google.com/abc-defg-hij', 'meet'],
  ['https://teams.microsoft.com/v2/', 'teams'],
  ['https://teams.live.com/meet/9393', 'teams'],
  ['https://teams.cloud.microsoft/v2/?meetingjoin=true', 'teams'],
  ['https://app.zoom.us/wc/123456789/join?pwd=x', 'zoom'],
  ['https://us02web.zoom.us/wc/123456789/start', 'zoom'],
  ['https://zoom.us/wc/join/123456789', 'zoom'],
];
const NOT_CALL_URLS = [
  'https://meet.google.com/',
  'https://meet.google.com/landing',
  'https://zoom.us/j/123456789',
  'https://app.zoom.us/',
  'https://app.zoom.us/wc/',
  'https://zoom.us.evil.example/wc/123/join',
  'https://teams.microsoft.com.evil.example/v2/',
  'http://teams.cloud.microsoft/v2/',
];

describe('manifest, meeting-tabs and platform adapters agree', () => {
  it.each(CALL_URLS)('%s: one platform everywhere, content script and host permission cover it', (url, platform) => {
    expect(meetingPlatform(url)).toBe(platform);
    expect(ALL_ADAPTERS.filter((a) => a.isCallUrl(url)).map((a) => a.id)).toEqual([platform]);
    const scripts = manifest.content_scripts.flatMap((c) => c.matches);
    expect(matchesAny(scripts, url), 'content script').toBe(true);
    expect(matchesAny(manifest.host_permissions, url), 'host permission').toBe(true);
  });

  it.each(NOT_CALL_URLS)('%s: not a meeting anywhere that matters', (url) => {
    expect(meetingPlatform(url)).toBeNull();
    expect(ALL_ADAPTERS.some((a) => a.isCallUrl(url))).toBe(false);
  });
});

/* ---- panel hint ---- */

describe('panel: the tab has no content script', () => {
  it('describeMeetStatus says to reload the meeting tab', () => {
    expect(describeMeetStatus(null, null, 'zoom', true)).toEqual({ text: `Zoom sinyali yok · ${RELOAD_HINT}`, hasSignal: false });
    expect(RELOAD_HINT).toBe('Toplantı sekmesini bir kez yenileyin');
    expect(describeMeetStatus(null, null, 'zoom', false).text).toBe('Zoom sinyali yok');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  async function render(sendMessage: () => Promise<unknown>): Promise<string> {
    vi.stubGlobal('chrome', { tabs: { sendMessage } });
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(<MeetIndicator tabId={7} serverAccepts={null} platform="meet" />);
    });
    await act(async () => undefined);
    const text = host.textContent ?? '';
    await act(async () => root.unmount());
    return text;
  }

  it('sendMessage rejects (no receiver): the hint is shown', async () => {
    expect(await render(() => Promise.reject(new Error('Could not establish connection. Receiving end does not exist.')))).toContain(RELOAD_HINT);
  });

  it('the content script answers: no hint', async () => {
    const status = { platform: 'meet', inCall: true, participants: 3, speaking: ['Ada Example'], strategies: [], signalAgeMs: 100 };
    const text = await render(async () => status);
    expect(text).toContain('Meet: 3 katılımcı · konuşan: Ada Example');
    expect(text).not.toContain(RELOAD_HINT);
  });
});

