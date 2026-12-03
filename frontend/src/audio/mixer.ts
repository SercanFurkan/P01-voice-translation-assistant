/**
 * Web Audio graph (docs/ARCHITECTURE.md §4.2):
 *
 *   mic source ─► GainNode ─► input 0 ┐
 *                                     ├─ AudioWorkletNode("pcm-encoder") ─► GainNode(0) ─► destination
 *   tab source ─► GainNode ─► input 1 ┘          │ port.postMessage(levels, then ArrayBuffer)
 *                                                ▼
 *                                   onFrame(ArrayBuffer, levels)   (16 kHz PCM16 mono, 100 ms)
 *
 * The two sources enter the worklet on separate inputs so it can measure each one before it sums
 * them (audio.levels, ARCHITECTURE §17.7).

 * The context runs at the device's native rate; downsampling happens inside the worklet.
 * The silent output gain keeps the graph pulled without ever playing the mic back.
 */
import type { AudioSourceKind } from '@p01/shared';
import { PCM_WORKLET_NAME } from './dsp';

/* Structural subsets of the Web Audio API, so tests can inject fakes. */
export interface AudioNodeLike {
  connect(destination: unknown, output?: number, input?: number): unknown;
  disconnect(): void;
}
export interface GainNodeLike extends AudioNodeLike {
  gain: { value: number };
}
export interface WorkletNodeLike extends AudioNodeLike {
  port: { onmessage: ((event: { data: unknown }) => void) | null };
}
export interface AudioContextLike {
  readonly sampleRate: number;
  readonly state: string;
  readonly destination: unknown;
  readonly audioWorklet: { addModule(url: string): Promise<void> };
  createMediaStreamSource(stream: MediaStream): AudioNodeLike;
  createGain(): GainNodeLike;
  resume(): Promise<void>;
  close(): Promise<void>;
}

export interface MixerLike {
  init(workletUrl: string, signal?: AbortSignal): Promise<void>;
  addSource(kind: AudioSourceKind, stream: MediaStream): void;
  removeSource(kind: AudioSourceKind): void;
  setGain(kind: AudioSourceKind, value: number): void;
  dispose(): void;
}

/** Level of one frame per source, integer dBFS. */
export interface FrameLevels {
  mic: number;
  tab: number;
}

export type FrameHandler = (frame: ArrayBuffer, levels?: FrameLevels) => void;

/** Worklet input index of each source. */
const INPUT_INDEX: Record<AudioSourceKind, number> = { mic: 0, tab: 1 };

function isLevels(data: unknown): data is { type: 'levels' } & FrameLevels {
  if (typeof data !== 'object' || data === null) return false;
  const v = data as Record<string, unknown>;
  return v.type === 'levels' && typeof v.mic === 'number' && typeof v.tab === 'number';
}

export type WorkletNodeFactory = (ctx: AudioContextLike) => WorkletNodeLike;

export function createBrowserWorkletNode(ctx: AudioContextLike): WorkletNodeLike {
  return new AudioWorkletNode(ctx as unknown as BaseAudioContext, PCM_WORKLET_NAME, {
    numberOfInputs: 2,
    numberOfOutputs: 1,
    outputChannelCount: [1],
    channelCount: 1,
    channelCountMode: 'explicit',
  }) as unknown as WorkletNodeLike;
}

interface SourceChain {
  source: AudioNodeLike;
  gain: GainNodeLike;
}

export class AudioMixer implements MixerLike {
  private worklet: WorkletNodeLike | null = null;
  private sink: GainNodeLike | null = null;
  private readonly chains = new Map<AudioSourceKind, SourceChain>();
  /** Gains requested before a source existed (e.g. mic muted at start). */
  private readonly gains = new Map<AudioSourceKind, number>();
  /** Levels announced by the worklet for the frame that follows. */
  private pendingLevels: FrameLevels | undefined;

  constructor(
    private readonly ctx: AudioContextLike,
    private readonly onFrame: FrameHandler,
    private readonly createNode: WorkletNodeFactory = createBrowserWorkletNode,
  ) {}

  async init(workletUrl: string, signal?: AbortSignal): Promise<void> {
    await this.ctx.audioWorklet.addModule(workletUrl);
    signal?.throwIfAborted();
    const node = this.createNode(this.ctx);
    node.port.onmessage = (event) => {
      if (isLevels(event.data)) {
        this.pendingLevels = { mic: event.data.mic, tab: event.data.tab };
      } else if (event.data instanceof ArrayBuffer) {
        const levels = this.pendingLevels;
        this.pendingLevels = undefined;
        this.onFrame(event.data, levels);
      }
    };
    const sink = this.ctx.createGain();
    sink.gain.value = 0;
    node.connect(sink);
    sink.connect(this.ctx.destination);
    this.worklet = node;
    this.sink = sink;
  }

  addSource(kind: AudioSourceKind, stream: MediaStream): void {
    if (!this.worklet) throw new Error('AudioMixer.init() must run first');
    this.removeSource(kind);
    const source = this.ctx.createMediaStreamSource(stream);
    const gain = this.ctx.createGain();
    gain.gain.value = this.gains.get(kind) ?? 1;
    source.connect(gain);
    gain.connect(this.worklet, 0, INPUT_INDEX[kind]);
    this.chains.set(kind, { source, gain });
  }

  removeSource(kind: AudioSourceKind): void {
    const chain = this.chains.get(kind);
    if (!chain) return;
    chain.source.disconnect();
    chain.gain.disconnect();
    this.chains.delete(kind);
  }

  setGain(kind: AudioSourceKind, value: number): void {
    this.gains.set(kind, value);
    const chain = this.chains.get(kind);
    if (chain) chain.gain.gain.value = value;
  }

  hasSource(kind: AudioSourceKind): boolean {
    return this.chains.has(kind);
  }

  dispose(): void {
    for (const kind of [...this.chains.keys()]) this.removeSource(kind);
    if (this.worklet) {
      this.worklet.port.onmessage = null;
      this.worklet.disconnect();
    }
    this.sink?.disconnect();
    this.worklet = null;
    this.sink = null;
  }
}
