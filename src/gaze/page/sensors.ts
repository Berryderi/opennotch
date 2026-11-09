// Camera → MediaPipe face landmarker → head angles, and the microphone stream: shared by icon mode's overlay page
// (overlay.ts) and cursor mode's (cursor.ts). Moved from overlay.ts unchanged. Browser only.
import { FaceLandmarker, FilesetResolver } from "@mediapipe/tasks-vision";
import { AUDIO_BATCH_MS, AudioBatcher } from "../../core/gaze/pageLogic";
import { headAngles, SETTLE_MS } from "../../core/gaze/pointer";
import type { GazeErrorStage } from "../../core/gaze/protocol";
import { SAMPLE_RATE } from "../../core/voice";

/** The probe's camera settings (the passing aim test used these). */
const VIDEO = { width: 1280, height: 720, frameRate: 30 };
/** Same microphone settings as the voice bar (src/renderer/recorder.ts). */
const MIC = { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true };
/** Relative to the page (gaze://app/...); src/gaze/overlay.ts serves these folders. */
const WASM_DIR = "wasm";
const MODEL_PATH = "model/face_landmarker.task";
const WORKLET_PATH = "capture-worklet.js";
/** The name capture-worklet.ts registers its processor under. */
const WORKLET_NAME = "capture";
const MS_PER_SECOND = 1000;
const AUDIO_BATCH_SAMPLES = (AUDIO_BATCH_MS / MS_PER_SECOND) * SAMPLE_RATE;
/** How often sampling checks for a new frame (the probe's value). */
const POLL_MS = 10;
/** Time to read the calibration instruction before the first dot (the probe's value). */
export const CAL_INTRO_MS = 2500;
/** A dot that saw fewer than MIN_SAMPLES face frames is shown again, up to this many times in all (the probe's value). */
export const DOT_ATTEMPTS = 3;

export type Fail = (stage: GazeErrorStage, err: unknown) => void;

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The camera and the face landmarker. `onHead` gets every frame's head angles (null: no face in that frame). */
export class HeadTracker {
  /** Head angles from the newest frame that had a face. */
  private latest: { head: [number, number]; t: number } | null = null;
  private landmarker: FaceLandmarker | null = null;

  constructor(
    private readonly video: HTMLVideoElement,
    private readonly onHead: (now: DOMHighResTimeStamp, head: [number, number] | null) => void,
    private readonly fail: Fail,
  ) {}

  /** Camera, then MediaPipe. True once frames flow; false if either failed (already reported through `fail`). */
  async start(): Promise<boolean> {
    try {
      this.video.srcObject = await navigator.mediaDevices.getUserMedia({ video: VIDEO });
      await this.video.play();
    } catch (err) {
      this.fail("camera", err);
      return false;
    }
    try {
      const fileset = await FilesetResolver.forVisionTasks(WASM_DIR);
      const create = (delegate: "GPU" | "CPU"): Promise<FaceLandmarker> =>
        FaceLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: MODEL_PATH, delegate },
          runningMode: "VIDEO",
          numFaces: 1,
          outputFacialTransformationMatrixes: true,
        });
      // As the probe: the GPU delegate where WebGL allows it, else the CPU.
      this.landmarker = await create("GPU").catch(() => create("CPU"));
    } catch (err) {
      this.fail("model", err);
      return false;
    }
    this.video.requestVideoFrameCallback(this.onFrame);
    return true;
  }

  private readonly onFrame = (now: DOMHighResTimeStamp): void => {
    const landmarker = this.landmarker;
    if (!landmarker) return;
    if (this.video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
      let head: [number, number] | null;
      try {
        head = headAngles(landmarker.detectForVideo(this.video, now).facialTransformationMatrixes?.[0]?.data);
      } catch (err) {
        // Tracking has stopped for good; main turns gaze mode off.
        this.fail("model", err);
        return;
      }
      if (head) this.latest = { head, t: now };
      this.onHead(now, head);
    }
    this.video.requestVideoFrameCallback(this.onFrame);
  };

  /** Waits SETTLE_MS for the head to get there, then collects one value per new face frame for `sampleMs`. */
  async sampleAt<T>(sampleMs: number, collect: (head: [number, number]) => T): Promise<T[]> {
    await sleep(SETTLE_MS);
    const out: T[] = [];
    const end = performance.now() + sampleMs;
    let seen = this.latest?.t ?? 0;
    while (performance.now() < end) {
      const latest = this.latest;
      if (latest && latest.t !== seen) {
        seen = latest.t;
        out.push(collect(latest.head));
      }
      await sleep(POLL_MS);
    }
    return out;
  }
}

/** The microphone at SAMPLE_RATE in AUDIO_BATCH_MS batches, for the keyword spotter. A failure goes to `fail` ("mic"). */
export async function startMic(onBatch: (batch: Float32Array) => void, fail: Fail): Promise<void> {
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
