// @vitest-environment happy-dom
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BackgroundController } from '../src/background/controller';
import { MeetPageAgent, debugRequested } from '../src/meet/agent';
import { ALL_ADAPTERS } from '../src/meet/platforms';
import type { MeetSignalEnvelope, MeetStatus } from '../src/meet/contract';
import { MeetIndicator } from '../src/panel/MeetIndicator';
import { STALE_MS, describeMeetStatus } from '../src/panel/meet-status';
import type { CaptureOptions } from '../src/messages';
import { CallLog, fakeBackground } from './fakes';
import { fakeObserver, load, pidOfDevice, tile } from './meet-helpers';

const CALL = 'https://meet.google.com/abc-defg-hij';

function agentHarness(href: string) {
  document.body.innerHTML = '';
  load('grid-meter.html');
  let t = 1_000_000;
  const ctl = { href };
  const sent: MeetSignalEnvelope[] = [];
  const logs: string[] = [];
  const obs = fakeObserver();
  const agent = new MeetPageAgent({
    adapters: ALL_ADAPTERS,
    doc: document,
    href: () => ctl.href,
    now: () => t,
    setInterval: () => 1,
    clearInterval: () => undefined,
    send: (e) => sent.push(e),
    log: (l) => logs.push(l),
    createObserver: obs.create,
  });
  const run = (ms: number, bursts: Element[] = []) => {
    for (let i = 0; i < ms / 100; i++) {
      t += 100;
      for (const b of bursts) obs.mutate(b);
      if (i % 2 === 1) agent.poll();
    }
  };
  return { agent, ctl, sent, logs, run };
}
const meter = (n: number) => tile(n).querySelector('.m, .Hj1YDf')!;

describe('MeetPageAgent', () => {
  it('only runs on a call URL, follows SPA navigation, and reports "no signal" elsewhere', () => {
    const h = agentHarness('https://meet.google.com/');
    h.run(2000);
    expect(h.agent.status()).toMatchObject({ inCall: false, participants: 0 });
    h.ctl.href = CALL;
    h.run(1000);
    expect(h.agent.status()).toMatchObject({ inCall: true, participants: 4 });
    h.ctl.href = 'https://meet.google.com/landing';
    h.run(400);
    expect(h.agent.status().inCall).toBe(false);
  });

  it('sends nothing until a capture of this tab is on; turning it on resends the roster', () => {
    const h = agentHarness(CALL);
    h.run(1500, [meter(101)]);
    expect(h.sent).toEqual([]);
    h.agent.handleMessage({ type: 'speakers.capture', active: true });
    h.run(600, [meter(101)]);
    const kinds = h.sent.map((e) => e.signal.kind);
    expect(kinds).toContain('participants');
    expect(kinds).toContain('speaking');
    for (const e of h.sent) expect(e).toMatchObject({ target: 'offscreen', type: 'speakers.signal' });
    const roster = h.sent.find((e) => e.signal.kind === 'participants')!.signal;
    expect(roster.platform).toBe('meet');
    expect(roster.kind === 'participants' && roster.participants).toHaveLength(4);
    h.agent.handleMessage({ type: 'speakers.capture', active: false });
    const count = h.sent.length;
    h.run(3000, [meter(102)]);
    expect(h.sent).toHaveLength(count);
  });

  it('leaving the call closes speaking intervals (edge sent while capture is on)', () => {
    const h = agentHarness(CALL);
    h.agent.handleMessage({ type: 'speakers.capture', active: true });
    h.run(1500, [meter(101)]);
    h.ctl.href = 'https://meet.google.com/';
    h.run(400);
    const edges = h.sent.flatMap((e) => (e.signal.kind === 'speaking' ? e.signal.events : []));
    expect(edges.at(-1)).toMatchObject({ pid: pidOfDevice(101), speaking: false });
  });

  it('answers meet.status.get and ignores unknown messages', () => {
    const h = agentHarness(CALL);
    h.run(1000, [meter(103)]);
    const status = h.agent.handleMessage({ type: 'speakers.status.get' }) as MeetStatus;
    expect(status).toMatchObject({ inCall: true, participants: 4, speaking: ['Cem Example'] });
    expect(h.agent.handleMessage({ type: 'whatever' })).toBeUndefined();
    expect(h.agent.handleMessage(null)).toBeUndefined();
  });

  it('debug logging is opt-in and names never appear', () => {
    const h = agentHarness(CALL);
    h.agent.handleMessage({ type: 'speakers.capture', active: true });
    h.run(2000, [meter(101)]);
    expect(h.logs.length).toBeGreaterThan(0);
    expect(h.logs.join('\n')).not.toMatch(/Example|Ada|Bora|Cem|You/);
    expect(debugRequested('?minuvoDebug=1', null, null)).toBe(true);
    expect(debugRequested('', '1', null)).toBe(true);
    expect(debugRequested('', null, true)).toBe(true);
    expect(debugRequested('?minuvoDebug=0', null, null)).toBe(false);
    expect(debugRequested('', null, null)).toBe(false);
  });
});

describe('MeetPageAgent: platform routing', () => {
  it('a Teams URL starts the Teams adapter and signals carry platform "teams"; leaving to Meet switches the adapter', () => {
    document.body.innerHTML = '';
    let t = 1_000_000;
    const ctl = { href: 'https://teams.microsoft.com/v2/' };
    const sent: MeetSignalEnvelope[] = [];
    const agent = new MeetPageAgent({
      adapters: ALL_ADAPTERS,
      doc: document,
      href: () => ctl.href,
      now: () => t,
      setInterval: () => 1,
      clearInterval: () => undefined,
      send: (e) => sent.push(e),
    });
    document.body.innerHTML =
      '<div data-tid="video-item-container-Ada Example"><div data-tid="voice-level-stream-outline"></div></div><div data-tid="video-item-container-Bora Example"></div>';
    agent.setCapture(true);
    for (let i = 0; i < 6; i++) {
      t += 200;
      agent.poll();
    }
    expect(agent.status()).toMatchObject({ platform: 'teams', inCall: true, participants: 2 });
    expect(sent.length).toBeGreaterThan(0);
    for (const e of sent) expect(e.signal.platform).toBe('teams');
    ctl.href = 'https://meet.google.com/abc-defg-hij';
    t += 200;
    agent.poll();
    expect(agent.status().platform).toBe('meet');
    ctl.href = 'https://app.zoom.us/wc/123456789/join';
    t += 200;
    agent.poll();
    expect(agent.status().platform).toBe('zoom');
    ctl.href = 'https://example.org/';
    t += 200;
    agent.poll();
    expect(agent.status()).toMatchObject({ platform: null, inCall: false });
  });
});

describe('BackgroundController tells the Meet tab when a capture starts and ends', () => {
  const OPTS: CaptureOptions = {
    mic: false,
    sourceLanguage: 'tr',
    targetLanguage: 'en',
    consent: { noticeVersion: '2026-12-02.1', method: 'user_confirmed', confirmedAt: '2026-12-02T10:00:00.000Z' },
  };

  it('sends meet.capture active:true after start and active:false after stop / when the capture finished', async () => {
    const { deps } = fakeBackground(new CallLog());
    const told: Array<[number, unknown]> = [];
    deps.tabs.sendMessage = async (id, m) => {
      told.push([id, m]);
    };
    const c = new BackgroundController(deps);
    await c.start(7, OPTS);
    await c.stop();
    await c.start(7, OPTS);
    c.onCaptureFinished();
    expect(told).toEqual([
      [7, { type: 'speakers.capture', active: true }],
      [7, { type: 'speakers.capture', active: false }],
      [7, { type: 'speakers.capture', active: true }],
      [7, { type: 'speakers.capture', active: false }],
    ]);
  });

  it('a tab without a content script (rejected message) does not break the start', async () => {
    const { deps } = fakeBackground(new CallLog());
    deps.tabs.sendMessage = async () => {
      throw new Error('Could not establish connection. Receiving end does not exist.');
    };
    expect(await new BackgroundController(deps).start(7, OPTS)).toEqual({ ok: true });
  });
});

describe('side panel line', () => {
  const status = (p: Partial<MeetStatus> = {}): MeetStatus => ({ platform: 'meet', inCall: true, participants: 4, speaking: ['Ada Example'], strategies: ['meter'], signalAgeMs: 200, ...p });

  it('shows participants and the speaker', () => {
    expect(describeMeetStatus(status(), true)).toEqual({ text: 'Meet: 4 katılımcı · konuşan: Ada Example', hasSignal: true });
    expect(describeMeetStatus(status({ speaking: [] }), true).text).toBe('Meet: 4 katılımcı · konuşan: —');
    expect(describeMeetStatus(status({ speaking: ['A', 'B', 'C'] }), null).text).toBe('Meet: 4 katılımcı · konuşan: A, B +');
  });

  it('says when the server does not use the signal', () => {
    expect(describeMeetStatus(status(), false).text).toContain('sunucu kullanmıyor');
  });

  it('"Meet sinyali yok" for no content script, not in a call, no tiles, stale readings', () => {
    for (const s of [null, status({ inCall: false }), status({ participants: 0 }), status({ signalAgeMs: null }), status({ signalAgeMs: STALE_MS + 1 })]) {
      expect(describeMeetStatus(s, true)).toEqual({ text: 'Meet sinyali yok', hasSignal: false });
    }
  });

  it('the component renders the line (no signal before the first answer)', () => {
    const html = renderToStaticMarkup(<MeetIndicator tabId={null} serverAccepts={null} platform="meet" />);
    expect(html).toContain('Meet sinyali yok');
    expect(html).toContain('meet-line');
  });
});
