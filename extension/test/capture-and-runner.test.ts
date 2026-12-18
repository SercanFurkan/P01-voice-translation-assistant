import { describe, expect, it } from 'vitest';
import { BackgroundController } from '../src/background/controller';
import type { CaptureOptions, OffscreenCommand, PanelEvent } from '../src/messages';
import { CaptureError, startCapture } from '../src/offscreen/capture';
import { MeetingRunner } from '../src/offscreen/runner';
import { CallLog, FakeSocket, FakeTimers, fakeAudio, fakeBackground } from './fakes';

const OPTS: CaptureOptions = {
  mic: true,
  sourceLanguage: 'tr',
  targetLanguage: 'en',
  consent: { noticeVersion: '2026-12-02.1', method: 'user_confirmed', confirmedAt: '2026-12-02T10:00:00.000Z' },
};
const STARTED = { type: 'session.started', sessionId: 's1', resumeToken: 'r', config: {}, startedAt: '', services: {}, downloads: {} };

describe('startCapture', () => {
  it('plays the tab back, mixes tab and mic into the worklet, keeps the sink silent', async () => {
    const audio = fakeAudio();
    const frames: ArrayBuffer[] = [];
    const h = await startCapture(audio.deps, 'sid', true, (f) => frames.push(f));
    expect(h).toMatchObject({ micActive: true, micWarning: null });
    expect(audio.connections).toEqual(['tab->destination', 'tab->worklet', 'mic->worklet', 'worklet->sink', 'sink->destination']);
    audio.worklet.port.onmessage?.({ data: new ArrayBuffer(3200) });
    expect(frames).toHaveLength(1);
    h.stop();
    expect(audio.stopped.sort()).toEqual(['mic', 'tab']);
    expect(audio.worklet.port.onmessage).toBeNull();
  });

  it('a socket closed before session.started publishes a readable failure, then failed', async () => {
    const { runner, events, sockets } = runnerSetup(new CallLog());
    await runner.start('sid', 'tok', OPTS);
    sockets[0]!.drop();
    await new Promise<void>((r) => setTimeout(r, 0));
    const i = events.findIndex((e) => e.kind === 'failure');
    expect(i).toBeGreaterThan(-1);
    expect(events[i]).toMatchObject({ code: 'CONNECT_FAILED', text: expect.stringContaining('start.cmd') });
    expect(events.slice(i)).toContainEqual({ kind: 'phase', phase: 'failed' });
  });

  it('mic denied → tab-only with a warning', async () => {
    const audio = fakeAudio(undefined, { micDenied: true });
    const h = await startCapture(audio.deps, 'sid', true, () => undefined);
    expect(h.micActive).toBe(false);
    expect(h.micWarning).toMatch(/meeting audio only/);
    expect(audio.connections).not.toContain('mic->worklet');
  });

  it('tab capture failure throws CaptureError', async () => {
    const audio = fakeAudio(undefined, { tabFails: true });
    await expect(startCapture(audio.deps, 'sid', false, () => undefined)).rejects.toBeInstanceOf(CaptureError);
  });
});

function runnerSetup(log: CallLog, audioOpts: { tabFails?: boolean; micDenied?: boolean } = {}) {
  const events: PanelEvent[] = [];
  const sockets: FakeSocket[] = [];
  let finished = 0;
  const audio = fakeAudio(log, audioOpts);
  const runner = new MeetingRunner({
    capture: audio.deps,
    createSocket: (url) => {
      const s = new FakeSocket(url, log);
      sockets.push(s);
      return s;
    },
    wsUrl: 'ws://127.0.0.1:8787/ws',
    publish: (e) => events.push(e),
    onFinished: () => finished++,
    timers: new FakeTimers(),
    probeServer: async () => false,
  });
  return { runner, events, sockets, audio, finished: () => finished };
}

describe('MeetingRunner', () => {
  it('tab capture fails → clear error, no socket, no session', async () => {
    const { runner, events, sockets, finished } = runnerSetup(new CallLog(), { tabFails: true });
    await runner.start('sid', 'tok', OPTS);
    expect(sockets).toHaveLength(0);
    expect(events).toContainEqual(expect.objectContaining({ kind: 'failure', code: 'TAB_CAPTURE_FAILED' }));
    expect(finished()).toBe(1);
  });

  it('mic denied → tab-only session (audioSources ["tab"]) plus a warning', async () => {
    const { runner, events, sockets } = runnerSetup(new CallLog(), { micDenied: true });
    await runner.start('sid', 'tok', OPTS);
    sockets[0]!.open();
    expect(sockets[0]!.texts()[1]).toMatchObject({ type: 'session.start', config: { audioSources: ['tab'] } });
    expect(events).toContainEqual(expect.objectContaining({ kind: 'warning', code: 'MIC_DENIED' }));
  });

  it('stop releases the audio and ends the session', async () => {
    const { runner, sockets, audio } = runnerSetup(new CallLog());
    await runner.start('sid', 'tok', OPTS);
    sockets[0]!.open();
    sockets[0]!.receive(STARTED);
    runner.stop();
    expect(audio.stopped.sort()).toEqual(['mic', 'tab']);
    expect(sockets[0]!.texts().map((m) => m.type)).toContain('session.end');
  });
});

describe('end-to-end order (fake chrome.* and fake socket)', () => {
  it('gesture → stream id → offscreen document (once) → auth → session.start → binary frames', async () => {
    const log = new CallLog();
    const { deps } = fakeBackground(log);
    const { runner, sockets, audio } = runnerSetup(log);
    // Deliver offscreen commands to the runner like chrome.runtime.sendMessage would.
    const send = deps.runtime.sendMessage;
    deps.runtime.sendMessage = async (m: OffscreenCommand) => {
      await send(m);
      if (m.type === 'offscreen.start') await runner.start(m.streamId, m.token, m.options);
    };
    const controller = new BackgroundController(deps);

    log.add('gesture');
    await controller.start(7, OPTS);
    sockets[0]!.open();
    sockets[0]!.receive(STARTED);
    audio.worklet.port.onmessage?.({ data: new ArrayBuffer(3200) });

    expect(log.calls).toEqual([
      'gesture',
      'streamId:7',
      'offscreen.create',
      'send:offscreen.start',
      'gum:tab',
      'gum:mic',
      'ws:auth',
      'ws:session.start',
      'ws:binary',
    ]);
  });
});
