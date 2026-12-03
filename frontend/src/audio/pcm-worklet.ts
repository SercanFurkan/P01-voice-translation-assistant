/**
 * AudioWorklet processor "pcm-encoder": mixed input -> 16 kHz PCM16 mono frames (100 ms),
 * posted to the main thread as transferable ArrayBuffers. Bundled by Vite via
 * `import url from './pcm-worklet.ts?worker&url'` (see worklet-url.ts).
 */
import { LevelMeter, PCM_WORKLET_NAME, PcmEncoder, int16ToLittleEndianBuffer, mixSourceInputs } from './dsp';

// AudioWorkletGlobalScope is not part of lib.dom, declare what we use.
declare const sampleRate: number;
declare const registerProcessor: (name: string, ctor: new () => unknown) => void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

class PcmEncoderProcessor extends AudioWorkletProcessor {
  private readonly encoder = new PcmEncoder(sampleRate);
  private readonly meter = new LevelMeter();

  /** Input 0 = microphone, input 1 = tab audio (see mixer.ts). */
  process(inputs: Float32Array[][]): boolean {
    const { mixed, mic, tab } = mixSourceInputs(inputs, 128);
    this.meter.push(mic, tab);
    for (const frame of this.encoder.push([mixed], 128)) {
      // Levels of the sources (before mixing) go first; the mixer attaches them to the frame that follows.
      this.port.postMessage({ type: 'levels', ...this.meter.take() });
      const buffer = int16ToLittleEndianBuffer(frame);
      this.port.postMessage(buffer, [buffer]);
    }
    return true; // keep the node alive
  }
}

registerProcessor(PCM_WORKLET_NAME, PcmEncoderProcessor);
