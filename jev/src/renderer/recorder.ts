import { MAX_LISTEN_MS, SAMPLE_RATE } from "../core/voice";
import { Endpointer } from "./endpointer";
import { FLUSHED } from "./recorder-protocol";

/** How long to wait for the last queued audio before closing anyway (the audio thread normally answers in a few ms). */
const FLUSH_TIMEOUT_MS = 200;
/** Quiet for this long ends a phrase. */
const PAUSE_MS = 1000;

/**
 * Listens to the default microphone at the model's rate, in memory only, and hands each phrase to
 * `onPhrase` when the speaker pauses. `stop` or `cancel` may come while `start` is still waiting for
 * the microphone, so `start` re-checks after every await.
 */
export class Recorder {
  private readonly endpointer = new Endpointer({ sampleRate: SAMPLE_RATE, pauseMs: PAUSE_MS, maxPhraseMs: MAX_LISTEN_MS });
  private stream: MediaStream | null = null;
  private context: AudioContext | null = null;
  private capture: AudioWorkletNode | null = null;
  private closed = false;
  private onFlushed: (() => void) | null = null;

  constructor(private readonly onPhrase: (samples: Float32Array) => void) {}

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
      else if (!this.closed) {
        const phrase = this.endpointer.push(e.data);
        if (phrase) this.onPhrase(phrase);
      }
    };
    context.createMediaStreamSource(stream).connect(capture);
  }

  /** The phrase in progress, including audio still queued on the audio thread; the microphone is released. */
  async stop(): Promise<Float32Array | null> {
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
    return this.endpointer.flush();
  }

  /** Releases the microphone; the phrase in progress is dropped. */
  cancel(): void {
    this.close();
    this.endpointer.flush();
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
