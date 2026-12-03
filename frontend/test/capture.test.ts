import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AudioSourceKind } from '@p01/shared';
import { AudioCapture, CaptureError, mapCaptureError } from '../src/audio/capture';
import {
  AudioMixer,
  type AudioContextLike,
  type AudioNodeLike,
  type GainNodeLike,
  type MixerLike,
  type WorkletNodeLike,
} from '../src/audio/mixer';
import { deferred } from './fixtures';

/* ---------- fakes ---------- */

class FakeTrack {
  enabled = true;
  stopped = false;
  private listeners = new Set<() => void>();
  constructor(readonly kind: 'audio' | 'video') {}
  stop() {
    this.stopped = true;
  }
  addEventListener(type: string, l: () => void) {
    if (type === 'ended') this.listeners.add(l);
  }
  removeEventListener(type: string, l: () => void) {
    if (type === 'ended') this.listeners.delete(l);
  }
  applyConstraints = vi.fn(async () => undefined);
  endByUser() {
    this.stopped = true;
    for (const l of [...this.listeners]) l();
  }
  get listenerCount() {
    return this.listeners.size;
  }
}

class FakeStream {
  constructor(readonly tracks: FakeTrack[]) {}
  getTracks() {
    return this.tracks;
  }
  getAudioTracks() {
    return this.tracks.filter((t) => t.kind === 'audio');
  }
  getVideoTracks() {
    return this.tracks.filter((t) => t.kind === 'video');
  }
}

const asStream = (s: FakeStream) => s as unknown as MediaStream;
const domError = (name: string) => Object.assign(new Error(name), { name });

class FakeMixer implements MixerLike {
  sources = new Map<AudioSourceKind, MediaStream>();
  gains = new Map<AudioSourceKind, number>();
  initUrl: string | null = null;
  disposed = false;
  failInit = false;
  emit: ((frame: ArrayBuffer) => void) | null = null;
  async init(url: string) {
    if (this.failInit) throw new Error('addModule failed');
    this.initUrl = url;
  }
  addSource(kind: AudioSourceKind, stream: MediaStream) {
    this.sources.set(kind, stream);
  }
  removeSource(kind: AudioSourceKind) {
    this.sources.delete(kind);
  }
  setGain(kind: AudioSourceKind, v: number) {
    this.gains.set(kind, v);
  }
  dispose() {
    this.disposed = true;
  }
}

function fakeContext(): AudioContextLike & { closed: boolean } {
  return {
    closed: false,
    sampleRate: 48000,
    state: 'running',
    destination: {},
    audioWorklet: { addModule: async () => undefined },
    createMediaStreamSource: () => fakeNode(),
    createGain: () => fakeGain(),
    resume: async () => undefined,
    async close() {
      this.closed = true;
    },
  };
}
function fakeNode(): AudioNodeLike {
  return { connect: vi.fn(), disconnect: vi.fn() };
}
function fakeGain(): GainNodeLike {
  return { ...fakeNode(), gain: { value: 1 } };
}

interface Setup {
  capture: AudioCapture;
  mixer: FakeMixer;
  ctx: ReturnType<typeof fakeContext>;
  frames: ArrayBuffer[];
  issues: string[];
  md: {
    getUserMedia: ReturnType<typeof vi.fn>;
    getDisplayMedia: ReturnType<typeof vi.fn>;
  };
  micStream: FakeStream;
  tabStream: FakeStream;
}

function setup(
  over: {
    getUserMedia?: () => Promise<unknown>;
    getDisplayMedia?: () => Promise<unknown>;
    noDisplayMedia?: boolean;
  } = {},
): Setup {
  const micStream = new FakeStream([new FakeTrack('audio')]);
  const tabStream = new FakeStream([new FakeTrack('video'), new FakeTrack('audio')]);
  const md = {
    getUserMedia: vi.fn(over.getUserMedia ?? (async () => micStream)),
    getDisplayMedia: vi.fn(over.getDisplayMedia ?? (async () => tabStream)),
  };
  const mixer = new FakeMixer();
  const ctx = fakeContext();
  const frames: ArrayBuffer[] = [];
  const issues: string[] = [];
  const capture = new AudioCapture({
    mediaDevices: (over.noDisplayMedia ? { getUserMedia: md.getUserMedia } : md) as never,
    createContext: () => ctx,
    createMixer: (_c, onFrame) => {
      mixer.emit = onFrame;
      return mixer;
    },
    workletUrl: '/worklet.js',
    onFrame: (f) => frames.push(f),
    onIssue: (e) => issues.push(e.code),
  });
  return { capture, mixer, ctx, frames, issues, md, micStream, tabStream };
}

/* ---------- error mapping ---------- */

describe('mapCaptureError', () => {
  it.each([
    ['NotAllowedError', 'mic', 'AUDIO_PERMISSION_DENIED'],
    ['SecurityError', 'mic', 'AUDIO_PERMISSION_DENIED'],
    ['NotFoundError', 'mic', 'AUDIO_DEVICE_NOT_FOUND'],
    ['OverconstrainedError', 'mic', 'AUDIO_DEVICE_NOT_FOUND'],
    ['NotReadableError', 'mic', 'AUDIO_CAPTURE_FAILED'],
    ['AbortError', 'mic', 'AUDIO_CAPTURE_FAILED'],
    ['NotAllowedError', 'tab', 'TAB_AUDIO_NOT_SHARED'],
    ['AbortError', 'tab', 'TAB_AUDIO_NOT_SHARED'],
    ['NotSupportedError', 'tab', 'BROWSER_UNSUPPORTED'],
    ['NotReadableError', 'tab', 'AUDIO_CAPTURE_FAILED'],
  ] as const)('%s on %s -> %s', (name, source, code) => {
    expect(mapCaptureError(domError(name), source).code).toBe(code);
  });

  it('handles non-Error rejections', () => {
    expect(mapCaptureError('boom', 'mic').code).toBe('AUDIO_CAPTURE_FAILED');
    expect(mapCaptureError(null, 'tab').code).toBe('AUDIO_CAPTURE_FAILED');
  });
});

/* ---------- AudioCapture ---------- */

describe('AudioCapture.start', () => {
  let s: Setup;
  beforeEach(() => {
    s = setup();
  });

  it('requests the constraints from the architecture doc', async () => {
    await s.capture.start({ mic: true, tab: true });
    expect(s.md.getUserMedia).toHaveBeenCalledWith({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
    const display = s.md.getDisplayMedia.mock.calls[0]?.[0];
    expect(display).toMatchObject({
      video: true,
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      systemAudio: 'include',
      selfBrowserSurface: 'exclude',
      surfaceSwitching: 'include',
      preferCurrentTab: false,
    });
  });

  it('opens the tab picker before the mic prompt (user activation)', async () => {
    const order: string[] = [];
    s = setup({
      getDisplayMedia: async () => {
        order.push('tab');
        return new FakeStream([new FakeTrack('video'), new FakeTrack('audio')]);
      },
      getUserMedia: async () => {
        order.push('mic');
        return new FakeStream([new FakeTrack('audio')]);
      },
    });
    await s.capture.start({ mic: true, tab: true });
    expect(order).toEqual(['tab', 'mic']);
  });

  it('mixes mic + tab and forwards worklet frames', async () => {
    const result = await s.capture.start({ mic: true, tab: true });
    expect(result).toEqual({ active: { mic: true, tab: true }, issues: [] });
    expect([...s.mixer.sources.keys()].sort()).toEqual(['mic', 'tab']);
    expect(s.mixer.initUrl).toBe('/worklet.js');
    const frame = new ArrayBuffer(3200);
    s.mixer.emit?.(frame);
    expect(s.frames).toEqual([frame]);
  });

  it('disables (never renders) the tab video track', async () => {
    await s.capture.start({ mic: false, tab: true });
    const video = s.tabStream.getVideoTracks()[0];
    expect(video?.enabled).toBe(false);
    expect(video?.stopped).toBe(false);
  });

  it('works mic-only without touching getDisplayMedia', async () => {
    const r = await s.capture.start({ mic: true, tab: false });
    expect(r.active).toEqual({ mic: true, tab: false });
    expect(s.md.getDisplayMedia).not.toHaveBeenCalled();
  });

  it('works tab-only without touching the mic', async () => {
    const r = await s.capture.start({ mic: false, tab: true });
    expect(r.active).toEqual({ mic: false, tab: true });
    expect(s.md.getUserMedia).not.toHaveBeenCalled();
  });

  it('rejects when nothing is selected', async () => {
    await expect(s.capture.start({ mic: false, tab: false })).rejects.toBeInstanceOf(CaptureError);
  });

  it('mic permission denied -> AUDIO_PERMISSION_DENIED, nothing left running', async () => {
    s = setup({
      getUserMedia: async () => {
        throw domError('NotAllowedError');
      },
    });
    const err = (await s.capture.start({ mic: true, tab: true }).catch((e: unknown) => e)) as CaptureError;
    expect(err).toBeInstanceOf(CaptureError);
    expect(err.info.code).toBe('AUDIO_PERMISSION_DENIED');
    // the already granted tab share is released again
    expect(s.tabStream.tracks.every((t) => t.stopped)).toBe(true);
    expect(s.ctx.closed).toBe(true);
    expect(s.capture.active).toEqual({ mic: false, tab: false });
  });

  it('no mic device -> AUDIO_DEVICE_NOT_FOUND', async () => {
    s = setup({
      getUserMedia: async () => {
        throw domError('NotFoundError');
      },
    });
    const err = (await s.capture.start({ mic: true, tab: false }).catch((e: unknown) => e)) as CaptureError;
    expect(err.info.code).toBe('AUDIO_DEVICE_NOT_FOUND');
  });

  it('tab picker cancelled with mic on -> warning, continues mic-only', async () => {
    s = setup({
      getDisplayMedia: async () => {
        throw domError('NotAllowedError');
      },
    });
    const r = await s.capture.start({ mic: true, tab: true });
    expect(r.active).toEqual({ mic: true, tab: false });
    expect(r.issues.map((i) => i.code)).toEqual(['TAB_AUDIO_NOT_SHARED']);
  });

  it('tab shared without audio track -> TAB_AUDIO_NOT_SHARED and the share is released', async () => {
    const videoOnly = new FakeStream([new FakeTrack('video')]);
    s = setup({ getDisplayMedia: async () => videoOnly });
    const r = await s.capture.start({ mic: true, tab: true });
    expect(r.issues.map((i) => i.code)).toEqual(['TAB_AUDIO_NOT_SHARED']);
    expect(r.active.tab).toBe(false);
    expect(videoOnly.tracks[0]?.stopped).toBe(true);
  });

  it('tab-only and no audio -> start fails with TAB_AUDIO_NOT_SHARED', async () => {
    s = setup({ getDisplayMedia: async () => new FakeStream([new FakeTrack('video')]) });
    const err = (await s.capture.start({ mic: false, tab: true }).catch((e: unknown) => e)) as CaptureError;
    expect(err.info.code).toBe('TAB_AUDIO_NOT_SHARED');
  });

  it('browser without getDisplayMedia -> BROWSER_UNSUPPORTED issue, mic continues', async () => {
    s = setup({ noDisplayMedia: true });
    const r = await s.capture.start({ mic: true, tab: true });
    expect(r.issues.map((i) => i.code)).toEqual(['BROWSER_UNSUPPORTED']);
    expect(r.active).toEqual({ mic: true, tab: false });
  });

  it('worklet failing to load -> AUDIO_CAPTURE_FAILED and cleanup', async () => {
    s.mixer.failInit = true;
    const err = (await s.capture.start({ mic: true, tab: false }).catch((e: unknown) => e)) as CaptureError;
    expect(err.info.code).toBe('AUDIO_CAPTURE_FAILED');
    expect(s.micStream.tracks[0]?.stopped).toBe(true);
    expect(s.mixer.disposed).toBe(true);
  });

  it('releases a tab granted after Stop without opening the mic prompt', async () => {
    const picker = deferred<FakeStream>();
    s.md.getDisplayMedia.mockReturnValueOnce(picker.promise);
    const result = expect(s.capture.start({ mic: true, tab: true })).rejects.toMatchObject({ name: 'AbortError' });

    s.capture.stop();
    picker.resolve(s.tabStream);
    await result;

    expect(s.md.getUserMedia).not.toHaveBeenCalled();
    expect(s.tabStream.tracks.every((track) => track.stopped)).toBe(true);
    expect(s.capture.active).toEqual({ mic: false, tab: false });
    expect(s.ctx.closed).toBe(true);
  });

  it('releases a late mic grant without disturbing a newer capture', async () => {
    const prompt = deferred<FakeStream>();
    const lateMic = new FakeStream([new FakeTrack('audio')]);
    s.md.getUserMedia.mockReturnValueOnce(prompt.promise);
    const first = expect(s.capture.start({ mic: true, tab: false })).rejects.toMatchObject({ name: 'AbortError' });

    s.capture.stop();
    await s.capture.start({ mic: true, tab: false });
    prompt.resolve(lateMic);
    await first;

    expect(lateMic.tracks.every((track) => track.stopped)).toBe(true);
    expect(s.micStream.tracks.every((track) => track.stopped)).toBe(false);
    expect(s.mixer.sources.get('mic')).toBe(s.micStream);
    expect(s.capture.active).toEqual({ mic: true, tab: false });
  });

  it('skips mixer initialization when context resume finishes after Stop', async () => {
    const resume = deferred<void>();
    s.ctx.resume = () => resume.promise;
    const result = expect(s.capture.start({ mic: true, tab: false })).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(s.capture.active.mic).toBe(true));

    s.capture.stop();
    resume.resolve();
    await result;

    expect(s.micStream.tracks.every((track) => track.stopped)).toBe(true);
    expect(s.ctx.closed).toBe(true);
    expect(s.mixer.initUrl).toBeNull();
  });

  it('cleans up a mixer that finishes initialization after Stop', async () => {
    const loaded = deferred<void>();
    const init = vi.spyOn(s.mixer, 'init').mockReturnValueOnce(loaded.promise);
    const result = expect(s.capture.start({ mic: true, tab: true })).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(init).toHaveBeenCalled());

    s.capture.stop();
    s.mixer.emit?.(new ArrayBuffer(3200));
    loaded.resolve();
    await result;

    expect(s.ctx.closed).toBe(true);
    expect(s.mixer.disposed).toBe(true);
    expect(s.mixer.sources.size).toBe(0);
    expect(s.frames).toHaveLength(0);
    expect([...s.tabStream.tracks, ...s.micStream.tracks].every((track) => track.stopped)).toBe(true);
  });
});

describe('AudioCapture runtime', () => {
  it('raises TAB_AUDIO_ENDED when the user stops sharing and keeps the mic', async () => {
    const s = setup();
    await s.capture.start({ mic: true, tab: true });
    s.tabStream.getAudioTracks()[0]?.endByUser();
    expect(s.issues).toEqual(['TAB_AUDIO_ENDED']);
    expect(s.mixer.sources.has('tab')).toBe(false);
    expect(s.mixer.sources.has('mic')).toBe(true);
    expect(s.capture.active).toEqual({ mic: true, tab: false });
  });

  it('can re-share the tab after it ended', async () => {
    const s = setup();
    await s.capture.start({ mic: true, tab: true });
    s.tabStream.getAudioTracks()[0]?.endByUser();
    const again = new FakeStream([new FakeTrack('video'), new FakeTrack('audio')]);
    s.md.getDisplayMedia.mockResolvedValueOnce(again);
    expect(await s.capture.reshareTab()).toBeNull();
    expect(s.mixer.sources.get('tab')).toBe(again);
    expect(s.capture.active.tab).toBe(true);
  });

  it('re-share reports the error when cancelled', async () => {
    const s = setup();
    await s.capture.start({ mic: true, tab: false });
    s.md.getDisplayMedia.mockRejectedValueOnce(domError('NotAllowedError'));
    expect((await s.capture.reshareTab())?.code).toBe('TAB_AUDIO_NOT_SHARED');
  });

  it('shares one picker for concurrent re-share requests and releases its late grant after Stop', async () => {
    const s = setup();
    await s.capture.start({ mic: true, tab: false });
    const picker = deferred<FakeStream>();
    s.md.getDisplayMedia.mockReturnValueOnce(picker.promise);

    const first = s.capture.reshareTab();
    const second = s.capture.reshareTab();
    expect(s.md.getDisplayMedia).toHaveBeenCalledTimes(1);
    s.capture.stop();
    picker.resolve(s.tabStream);
    expect(await Promise.all([first, second])).toMatchObject([{ code: 'INVALID_STATE' }, { code: 'INVALID_STATE' }]);

    expect(s.tabStream.tracks.every((track) => track.stopped)).toBe(true);
    expect(s.tabStream.getAudioTracks()[0]?.listenerCount).toBe(0);
    expect(s.mixer.sources.has('tab')).toBe(false);
    expect(s.capture.active.tab).toBe(false);
  });

  it('mic toggle sets the mixer gain, frames keep flowing', async () => {
    const s = setup();
    await s.capture.start({ mic: true, tab: true });
    s.capture.setMicEnabled(false);
    expect(s.mixer.gains.get('mic')).toBe(0);
    expect(s.capture.micMuted).toBe(true);
    s.capture.setMicEnabled(true);
    expect(s.mixer.gains.get('mic')).toBe(1);
  });

  it('stop() releases every track, disposes the graph, and silences frames', async () => {
    const s = setup();
    await s.capture.start({ mic: true, tab: true });
    const tabAudio = s.tabStream.getAudioTracks()[0];
    s.capture.stop();
    expect(s.micStream.tracks.every((t) => t.stopped)).toBe(true);
    expect(s.tabStream.tracks.every((t) => t.stopped)).toBe(true);
    expect(tabAudio?.listenerCount).toBe(0);
    expect(s.mixer.disposed).toBe(true);
    expect(s.ctx.closed).toBe(true);
    s.mixer.emit?.(new ArrayBuffer(3200));
    expect(s.frames).toHaveLength(0);
    expect(s.issues).toEqual([]); // our own stop must not raise TAB_AUDIO_ENDED
  });
});

describe('AudioMixer graph', () => {
  it('wires sources -> gain -> worklet -> silent sink -> destination and relays frames', async () => {
    const ctx = fakeContext();
    const sinkGain = fakeGain();
    const sourceGains: GainNodeLike[] = [];
    let first = true;
    ctx.createGain = () => {
      if (first) {
        first = false;
        return sinkGain;
      }
      const g = fakeGain();
      sourceGains.push(g);
      return g;
    };
    const worklet: WorkletNodeLike = { ...fakeNode(), port: { onmessage: null } };
    const frames: ArrayBuffer[] = [];
    const mixer = new AudioMixer(ctx, (f) => frames.push(f), () => worklet);
    await mixer.init('/w.js');
    expect(sinkGain.gain.value).toBe(0);
    expect(worklet.connect).toHaveBeenCalledWith(sinkGain);
    expect(sinkGain.connect).toHaveBeenCalledWith(ctx.destination);

    mixer.setGain('mic', 0); // set before the source exists
    mixer.addSource('mic', {} as MediaStream);
    mixer.addSource('tab', {} as MediaStream);
    expect(sourceGains[0]?.gain.value).toBe(0);
    expect(sourceGains[1]?.gain.value).toBe(1);
    // mic on worklet input 0, tab on input 1: the worklet measures them separately before it sums them
    expect(sourceGains[0]?.connect).toHaveBeenCalledWith(worklet, 0, 0);
    expect(sourceGains[1]?.connect).toHaveBeenCalledWith(worklet, 0, 1);

    const buf = new ArrayBuffer(3200);
    worklet.port.onmessage?.({ data: buf });
    worklet.port.onmessage?.({ data: 'not audio' });
    expect(frames).toEqual([buf]);

    mixer.removeSource('tab');
    expect(mixer.hasSource('tab')).toBe(false);
    mixer.dispose();
    expect(worklet.port.onmessage).toBeNull();
    expect(mixer.hasSource('mic')).toBe(false);
  });

  it('attaches the levels the worklet announced to the frame that follows, once', async () => {
    const ctx = fakeContext();
    const worklet: WorkletNodeLike = { ...fakeNode(), port: { onmessage: null } };
    const seen: Array<{ levels: { mic: number; tab: number } | undefined }> = [];
    const mixer = new AudioMixer(ctx, (_frame, levels) => seen.push({ levels }), () => worklet);
    await mixer.init('/w.js');

    worklet.port.onmessage?.({ data: { type: 'levels', mic: -42, tab: -100 } });
    worklet.port.onmessage?.({ data: new ArrayBuffer(3200) });
    worklet.port.onmessage?.({ data: new ArrayBuffer(3200) }); // no levels announced for this one
    worklet.port.onmessage?.({ data: { type: 'levels', mic: 'x', tab: 1 } }); // malformed: ignored
    worklet.port.onmessage?.({ data: new ArrayBuffer(3200) });

    expect(seen.map((s) => s.levels)).toEqual([{ mic: -42, tab: -100 }, undefined, undefined]);
  });

  it('refuses sources before init', () => {
    const mixer = new AudioMixer(fakeContext(), () => undefined, () => {
      throw new Error('unused');
    });
    expect(() => mixer.addSource('mic', {} as MediaStream)).toThrow();
  });

  it('skips building the worklet graph if stopped while loading the module', async () => {
    const ctx = fakeContext();
    const loaded = deferred<void>();
    ctx.audioWorklet.addModule = () => loaded.promise;
    const createNode = vi.fn(() => ({ ...fakeNode(), port: { onmessage: null } }));
    const mixer = new AudioMixer(ctx, () => undefined, createNode);
    const controller = new AbortController();
    const result = expect(mixer.init('/w.js', controller.signal)).rejects.toMatchObject({ name: 'AbortError' });

    controller.abort();
    loaded.resolve();
    await result;

    expect(createNode).not.toHaveBeenCalled();
  });
});
