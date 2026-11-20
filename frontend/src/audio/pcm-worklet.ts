/**
 * AudioWorklet processor "pcm-encoder": mixed input -> 16 kHz PCM16 mono frames (100 ms),
 * posted to the main thread as transferable ArrayBuffers. Bundled by Vite via
 * `import url from './pcm-worklet.ts?worker&url'` (see worklet-url.ts).
 */
import { PCM_WORKLET_NAME, PcmEncoder, int16ToLittleEndianBuffer } from './dsp';

// AudioWorkletGlobalScope is not part of lib.dom, declare what we use.
declare const sampleRate: number;
declare const registerProcessor: (name: string, ctor: new () => unknown) => void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

class PcmEncoderProcessor extends AudioWorkletProcessor {
  private readonly encoder = new PcmEncoder(sampleRate);

  process(inputs: Float32Array[][]): boolean {
    const channels = inputs[0] ?? [];
    for (const frame of this.encoder.push(channels, 128)) {
      const buffer = int16ToLittleEndianBuffer(frame);
      this.port.postMessage(buffer, [buffer]);
    }
    return true; // keep the node alive
  }
}

registerProcessor(PCM_WORKLET_NAME, PcmEncoderProcessor);
