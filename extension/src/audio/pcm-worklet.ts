/**
 * AudioWorklet processor "pcm-encoder" (same as frontend/src/audio/pcm-worklet.ts): mixed input -> 16 kHz PCM16
 * mono, 100 ms frames, posted as transferable ArrayBuffers.
 */
import { PCM_WORKLET_NAME, PcmEncoder, int16ToLittleEndianBuffer } from './dsp';

declare const sampleRate: number;
declare const registerProcessor: (name: string, ctor: new () => unknown) => void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

class PcmEncoderProcessor extends AudioWorkletProcessor {
  private readonly encoder = new PcmEncoder(sampleRate);

  process(inputs: Float32Array[][]): boolean {
    for (const frame of this.encoder.push(inputs[0] ?? [], 128)) {
      const buffer = int16ToLittleEndianBuffer(frame);
      this.port.postMessage(buffer, [buffer]);
    }
    return true;
  }
}

registerProcessor(PCM_WORKLET_NAME, PcmEncoderProcessor);
