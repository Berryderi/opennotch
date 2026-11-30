// The microphone stream, on its own so that voice control's page can use it without bundling MediaPipe (sensors.ts
// re-exports it for the gaze pages). Moved from sensors.ts unchanged. Browser only.
import { AUDIO_BATCH_MS, AudioBatcher } from "../../core/gaze/pageLogic";
import { SAMPLE_RATE } from "../../core/voice";

/** Same microphone settings as the voice bar (src/renderer/recorder.ts). */
const MIC = { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true };
/** Relative to the page (gaze://app/...); src/gaze/overlay.ts and src/control/overlay.ts serve it from the page folder. */
const WORKLET_PATH = "capture-worklet.js";
/** The name capture-worklet.ts registers its processor under. */
const WORKLET_NAME = "capture";
const MS_PER_SECOND = 1000;
const AUDIO_BATCH_SAMPLES = (AUDIO_BATCH_MS / MS_PER_SECOND) * SAMPLE_RATE;

/** Reports a microphone failure; the gaze pages' wider `Fail` (sensors.ts) fits it. */
export type MicFail = (stage: "mic", err: unknown) => void;

/** The microphone at SAMPLE_RATE in AUDIO_BATCH_MS batches, for the keyword spotter. A failure goes to `fail` ("mic"). */
export async function startMic(onBatch: (batch: Float32Array) => void, fail: MicFail): Promise<void> {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: MIC });
    // Chromium resamples the microphone to the context's rate.
    const context = new AudioContext({ sampleRate: SAMPLE_RATE });
    await context.audioWorklet.addModule(WORKLET_PATH);
    // No outputs: nothing is played back, and a sink node still runs.
    const capture = new AudioWorkletNode(context, WORKLET_NAME, { numberOfInputs: 1, numberOfOutputs: 0 });
    const batcher = new AudioBatcher(AUDIO_BATCH_SAMPLES);
    capture.port.onmessage = (e: MessageEvent<unknown>) => {
      // The worklet also answers flush requests; the gaze pages never send one, so only sample blocks arrive.
      if (!(e.data instanceof Float32Array)) return;
      for (const batch of batcher.push(e.data)) onBatch(batch);
    };
    context.createMediaStreamSource(stream).connect(capture);
  } catch (err) {
    fail("mic", err);
  }
}
