import { SAMPLE_RATE } from "../core/voice";
import { FLUSHED } from "./recorder-protocol";

/** How long to wait for the last queued audio before closing anyway (the audio thread normally answers in a few ms). */
const FLUSH_TIMEOUT_MS = 200;

/**
 * Records the default microphone at the model's rate, in memory only. `stop` or `cancel` may come
 * while `start` is still waiting for the microphone, so `start` re-checks after every await.
 */
export class Recorder {
  private stream: MediaStream | null = null;
  private context: AudioContext | null = null;
  private capture: AudioWorkletNode | null = null;
  private chunks: Float32Array[] = [];
  private closed = false;
  private onFlushed: (() => void) | null = null;

  async start(): Promise<void> {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    this.stream = stream;
    if (this.closed) return this.close();
    // Chromium resamples the microphone to the context's rate.
    const context = new AudioContext({ sampleRate: SAMPLE_RATE });
    this.context = context;
    await context.audioWorklet.addModule("capture-worklet.js");
    if (this.closed) return this.close();
    // No outputs: nothing is played back, and a sink node still runs.
    const capture = new AudioWorkletNode(context, "capture", { numberOfInputs: 1, numberOfOutputs: 0 });
    this.capture = capture;
    capture.port.onmessage = (e: MessageEvent<Float32Array | typeof FLUSHED>) => {
      if (e.data === FLUSHED) this.onFlushed?.();
      else this.chunks.push(e.data);
    };
    context.createMediaStreamSource(stream).connect(capture);
  }

  /** Everything heard, including audio still queued on the audio thread; the microphone is released. */
  async stop(): Promise<Float32Array> {
    const capture = this.capture;
    if (capture && !this.closed) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, FLUSH_TIMEOUT_MS);
        this.onFlushed = () => {
          clearTimeout(timer);
          resolve();
        };
        capture.port.postMessage("flush");
      });
    }
    this.close();
    const samples = new Float32Array(this.chunks.reduce((n, c) => n + c.length, 0));
    let offset = 0;
    for (const c of this.chunks) {
      samples.set(c, offset);
      offset += c.length;
    }
    this.chunks = [];
    return samples;
  }

  cancel(): void {
    this.close();
    this.chunks = [];
  }

  private close(): void {
    this.closed = true;
    this.onFlushed = null;
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    this.stream = null;
    this.capture = null;
    void this.context?.close().catch(() => {});
    this.context = null;
  }
}
