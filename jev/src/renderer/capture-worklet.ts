// Runs on the audio thread: hands each block of microphone samples to the recorder.
import { FLUSHED } from "./recorder-protocol";

declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void;

class Capture extends AudioWorkletProcessor {
  constructor() {
    super();
    // Port messages are ordered: this reply reaches the recorder after every block sent before it.
    this.port.onmessage = () => this.port.postMessage(FLUSHED);
  }

  process(inputs: Float32Array[][]): boolean {
    const channel = inputs[0]?.[0];
    // The engine reuses the block's buffer, so send a copy.
    if (channel) this.port.postMessage(channel.slice());
    return true;
  }
}

registerProcessor("capture", Capture);
