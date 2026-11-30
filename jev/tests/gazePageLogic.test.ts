import { describe, expect, it } from "vitest";
import { CALIBRATION_VERSION } from "../src/core/gaze/calibrationVersion";
import type { DesktopIcon } from "../src/core/gaze/icons";
import { AUDIO_BATCH_MS, AudioBatcher, blockedHost, calibrationFor, LivePointer, NO_FACE_MS } from "../src/core/gaze/pageLogic";
import { SMOOTH, type HeadFit } from "../src/core/gaze/pointer";
import { MAX_AUDIO_SAMPLES, parseCalibrated } from "../src/core/gaze/protocol";
import { SAMPLE_RATE } from "../src/core/voice";

/** Head angles [a, b] map straight to the screen point (a, b), so tests can aim in pixels. */
const IDENTITY: HeadFit = { mean: [0, 0], std: [1, 1], wx: [0, 1, 0], wy: [0, 0, 1] };
const NO_OFFSET = { x: 0, y: 0 };
const START = 1000;
const FRAME_MS = 33;

function icon(name: string, x: number, y: number): DesktopIcon {
  return { name, path: `C:\\Users\\user\\Desktop\\${name}.lnk`, x, y, w: 76, h: 70 };
}
const LEFT = icon("Left", 100, 100);
const RIGHT = icon("Right", 1800, 100);
const ICONS = [LEFT, RIGHT];

describe("constants", () => {
  it("hides the ring after 1 s without a face and batches the mic in ~100 ms", () => {
    expect(NO_FACE_MS).toBe(1000);
    expect(AUDIO_BATCH_MS).toBe(100);
  });
});

describe("calibrationFor", () => {
  it("builds the gaze:calibrated payload main accepts, at the saved-file version", () => {
    const calibration = calibrationFor(IDENTITY, { w: 1920, h: 1080 });
    expect(calibration).toEqual({ version: CALIBRATION_VERSION, fit: IDENTITY, screen: { width: 1920, height: 1080 } });
    expect(parseCalibrated({ calibration })).toEqual({ calibration });
  });
});

describe("blockedHost", () => {
  it("keeps only the host of a blocked URL, never its path or query", () => {
    expect(blockedHost("https://odml.pa.googleapis.com/v1/log")).toBe("odml.pa.googleapis.com");
    expect(blockedHost("https://example.com:8443/a/b?secret=1#x")).toBe("example.com:8443");
  });

  it.each(["", "inline", "eval", "wasm-eval", "not a url"])("marks %j as unparseable", (uri) => expect(blockedHost(uri)).toBe("(unparseable)"));
});

describe("AudioBatcher", () => {
  it("holds blocks until a whole batch is there, then carries the remainder over", () => {
    const batcher = new AudioBatcher(4);
    expect(batcher.push(new Float32Array([1, 2, 3]))).toEqual([]);
    expect(batcher.push(new Float32Array([4, 5, 6]))).toEqual([new Float32Array([1, 2, 3, 4])]);
    expect(batcher.push(new Float32Array([7, 8]))).toEqual([new Float32Array([5, 6, 7, 8])]);
  });

  it("splits a block longer than a batch into several batches", () => {
    const batcher = new AudioBatcher(2);
    expect(batcher.push(new Float32Array([1, 2, 3, 4, 5]))).toEqual([new Float32Array([1, 2]), new Float32Array([3, 4])]);
    expect(batcher.push(new Float32Array([6]))).toEqual([new Float32Array([5, 6])]);
  });

  it("hands out batches it no longer writes to", () => {
    const batcher = new AudioBatcher(2);
    const [first] = batcher.push(new Float32Array([1, 2]));
    batcher.push(new Float32Array([3, 4]));
    expect(first).toEqual(new Float32Array([1, 2]));
  });

  it("the app's batch size (~100 ms at the model's rate) is within what main accepts", () => {
    const samples = (AUDIO_BATCH_MS / 1000) * SAMPLE_RATE;
    const [batch] = new AudioBatcher(samples).push(new Float32Array(samples));
    expect(batch).toHaveLength(1600);
    expect(batch!.length).toBeLessThanOrEqual(MAX_AUDIO_SAMPLES);
  });
});

describe("LivePointer", () => {
  it("highlights the icon nearest the pointer and sends it once, then only on change", () => {
    const pointer = new LivePointer(IDENTITY, NO_OFFSET, START);
    expect(pointer.frame(START, [120, 90], ICONS)).toEqual({ ring: LEFT, noFace: false, send: { path: LEFT.path } });
    expect(pointer.frame(START + FRAME_MS, [110, 95], ICONS)).toEqual({ ring: LEFT, noFace: false, send: null });
    // Smoothed: one frame far right only moves the pointer SMOOTH of the way, so it may take a few frames.
    let frame = pointer.frame(START + 2 * FRAME_MS, [1800, 100], ICONS);
    let t = START + 3 * FRAME_MS;
    while (frame.send === null) {
      frame = pointer.frame(t, [1800, 100], ICONS);
      t += FRAME_MS;
    }
    expect(frame).toEqual({ ring: RIGHT, noFace: false, send: { path: RIGHT.path } });
  });

  it("smooths with SMOOTH (weight of the newest frame)", () => {
    const pointer = new LivePointer(IDENTITY, NO_OFFSET, START);
    const icons = [icon("A", 0, 0), icon("B", 1000, 0)];
    pointer.frame(START, [0, 0], icons);
    // Raw point 1000 → smoothed 1000 * SMOOTH = 300: still nearest A. Just past the midpoint is B.
    expect(pointer.frame(START + FRAME_MS, [1000, 0], icons).ring).toBe(icons[0]);
    const justOverHalf = (500 + 1) / SMOOTH;
    const other = new LivePointer(IDENTITY, NO_OFFSET, START);
    other.frame(START, [0, 0], icons);
    expect(other.frame(START + FRAME_MS, [justOverHalf, 0], icons).ring).toBe(icons[1]);
  });

  it("subtracts the re-centre offset (the average miss)", () => {
    const pointer = new LivePointer(IDENTITY, { x: -1700, y: 0 }, START);
    // Raw 100 is next to LEFT, but the offset says predictions land 1700 px too far left.
    expect(pointer.frame(START, [100, 100], ICONS).ring).toBe(RIGHT);
  });

  it("sends nothing while it has never seen a face for less than NO_FACE_MS", () => {
    const pointer = new LivePointer(IDENTITY, NO_OFFSET, START);
    expect(pointer.frame(START + NO_FACE_MS - 1, null, ICONS)).toEqual({ ring: null, noFace: false, send: null });
  });

  it("no face for NO_FACE_MS: ring hidden, 'no face' shown, null sent once", () => {
    const pointer = new LivePointer(IDENTITY, NO_OFFSET, START);
    expect(pointer.frame(START + NO_FACE_MS, null, ICONS)).toEqual({ ring: null, noFace: true, send: { path: null } });
    expect(pointer.frame(START + NO_FACE_MS + FRAME_MS, null, ICONS)).toEqual({ ring: null, noFace: true, send: null });
  });

  it("keeps the highlight through a short loss of the face, drops it after NO_FACE_MS, and picks it up again", () => {
    const pointer = new LivePointer(IDENTITY, NO_OFFSET, START);
    pointer.frame(START, [100, 100], ICONS);
    expect(pointer.frame(START + NO_FACE_MS - 1, null, ICONS)).toEqual({ ring: LEFT, noFace: false, send: null });
    expect(pointer.frame(START + NO_FACE_MS, null, ICONS)).toEqual({ ring: null, noFace: true, send: { path: null } });
    expect(pointer.frame(START + NO_FACE_MS + FRAME_MS, [100, 100], ICONS)).toEqual({ ring: LEFT, noFace: false, send: { path: LEFT.path } });
  });

  it("no icons: a face gives null (nothing to highlight)", () => {
    const pointer = new LivePointer(IDENTITY, NO_OFFSET, START);
    expect(pointer.frame(START, [100, 100], [])).toEqual({ ring: null, noFace: false, send: { path: null } });
  });
});
