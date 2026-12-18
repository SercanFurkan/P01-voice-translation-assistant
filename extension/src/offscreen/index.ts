import { workletUrl } from '../audio/worklet-url';
import { BACKEND_URL, platformSpeakersEnabled, wsUrl } from '../config';
import { isMeetSignalEnvelope } from '../meet/contract';
import { PANEL_PORT, type OffscreenCommand, type PanelPortMessage } from '../messages';
import type { AudioContextLike, MediaStreamLike, WorkletNodeLike } from './capture';
import { PanelHub } from './hub';
import type { SocketLike } from './live-connection';
import { MeetingRunner } from './runner';

const hub = new PanelHub();

const runner = new MeetingRunner({
  capture: {
    getUserMedia: (c) => navigator.mediaDevices.getUserMedia(c as MediaStreamConstraints) as Promise<MediaStreamLike>,
    createContext: () => new AudioContext() as unknown as AudioContextLike,
    createWorkletNode: (ctx, name) => new AudioWorkletNode(ctx as unknown as AudioContext, name) as unknown as WorkletNodeLike,
    workletUrl,
  },
  createSocket: (url) => new WebSocket(url) as unknown as SocketLike,
  wsUrl: wsUrl(),
  publish: (e) => hub.publish(e),
  fetchPlatformSpeakers: async () => platformSpeakersEnabled(await (await fetch(`${BACKEND_URL}/api/config`)).json()),
  probeServer: async () => {
    try {
      return (await fetch(`${BACKEND_URL}/api/config`)).ok;
    } catch {
      return false;
    }
  },
  onFinished: () => void chrome.runtime.sendMessage({ type: 'capture.finished' }).catch(() => undefined),
});

chrome.runtime.onMessage.addListener((raw) => {
  if (isMeetSignalEnvelope(raw)) {
    runner.handleMeetSignal(raw.signal);
    return false;
  }
  const msg = raw as OffscreenCommand;
  if (msg.target !== 'offscreen') return false;
  if (msg.type === 'offscreen.start') {
    hub.reset();
    void runner.start(msg.streamId, msg.token, msg.options);
  } else if (msg.type === 'offscreen.stop') {
    runner.stop();
  }
  return false;
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== PANEL_PORT) return;
  hub.attach({
    postMessage: (m: PanelPortMessage) => port.postMessage(m),
    onDisconnect: { addListener: (cb) => port.onDisconnect.addListener(() => cb()) },
  });
});
