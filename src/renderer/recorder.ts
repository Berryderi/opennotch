import { SAMPLE_RATE } from "../core/voice";

/**
 * Records the default microphone at the model's rate, in memory only. `stop` or `cancel` may come
 * while `start` is still waiting for the microphone, so `start` re-checks after every await.
 */
export class Recorder {
  private stream: MediaStream | null = null;
  private context: AudioContext | null = null;
  private chunks: Float32Array[] = [];
  private closed = false;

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
    capture.port.onmessage = (e: MessageEvent<Float32Array>) => this.chunks.push(e.data);
    context.createMediaStreamSource(stream).connect(capture);
  }

  /** Everything heard so far, as one buffer; the microphone is released. */
  stop(): Float32Array {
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
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    this.stream = null;
    void this.context?.close().catch(() => {});
    this.context = null;
  }
}
