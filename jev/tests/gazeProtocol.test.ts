import { describe, expect, it } from "vitest";
import type { Calibration } from "../src/core/gaze/calibration";
import {
  MAX_AUDIO_SAMPLES,
  MAX_BLOCKED_HOST_LENGTH,
  parseAimCommand,
  parseBlocked,
  parseAudio,
  parseCalibrated,
  parseCalibrateFailed,
  parseGazeError,
  parseHighlight,
  parseRecentred,
} from "../src/core/gaze/protocol";
import { SAMPLE_RATE } from "../src/core/voice";

const CALIBRATION: Calibration = {
  version: 1,
  fit: { mean: [0.1, 0.2], std: [1, 1], wx: [960, 100, 5], wy: [540, -5, 80] },
  screen: { width: 1920, height: 1080 },
};

describe("parseHighlight", () => {
  it("accepts a path or null", () => {
    expect(parseHighlight({ path: "C:\\Users\\user\\Desktop\\Notes.lnk" })).toEqual({ path: "C:\\Users\\user\\Desktop\\Notes.lnk" });
    expect(parseHighlight({ path: null })).toEqual({ path: null });
  });

  it.each([undefined, null, "C:\\x.lnk", {}, { path: 3 }, { path: undefined }, { path: ["C:\\x.lnk"] }])("rejects %j", (raw) =>
    expect(parseHighlight(raw)).toBeNull(),
  );
});

describe("parseAudio", () => {
  it("accepts a Float32Array up to the cap", () => {
    const batch = new Float32Array(SAMPLE_RATE / 10);
    expect(parseAudio(batch)).toBe(batch);
    expect(parseAudio(new Float32Array(MAX_AUDIO_SAMPLES))).not.toBeNull();
  });

  it("caps a batch well above the ~100 ms the page sends", () => {
    expect(MAX_AUDIO_SAMPLES).toBeGreaterThanOrEqual(SAMPLE_RATE / 10);
  });

  it("rejects an oversize batch", () => expect(parseAudio(new Float32Array(MAX_AUDIO_SAMPLES + 1))).toBeNull());

  it.each([undefined, null, [0.1, 0.2], new Float64Array(10), new Int16Array(10), { length: 10 }, "0.1"])("rejects %j", (raw) =>
    expect(parseAudio(raw)).toBeNull(),
  );
});

describe("parseRecentred", () => {
  it("accepts a finite offset", () => {
    expect(parseRecentred({ offset: { x: -12.5, y: 30 } })).toEqual({ offset: { x: -12.5, y: 30 } });
  });

  it.each([
    undefined,
    null,
    {},
    { offset: null },
    { offset: { x: 1 } },
    { offset: { x: "1", y: 2 } },
    { offset: { x: Number.NaN, y: 0 } },
    { offset: { x: 0, y: Number.POSITIVE_INFINITY } },
  ])("rejects %j", (raw) => expect(parseRecentred(raw)).toBeNull());
});

describe("parseCalibrated", () => {
  it("accepts a valid calibration", () => {
    expect(parseCalibrated({ calibration: CALIBRATION })).toEqual({ calibration: CALIBRATION });
  });

  it.each([
    undefined,
    null,
    {},
    { calibration: null },
    { calibration: { ...CALIBRATION, version: 2 } },
    { calibration: { ...CALIBRATION, fit: { ...CALIBRATION.fit, wx: [Number.NaN, 1, 2] } } },
    { calibration: { ...CALIBRATION, screen: { width: "1920", height: 1080 } } },
    CALIBRATION,
  ])("rejects %j", (raw) => expect(parseCalibrated(raw)).toBeNull());
});

describe("parseGazeError", () => {
  it.each(["camera", "model", "mic"] as const)("accepts stage %s", (stage) => {
    expect(parseGazeError({ stage, error: "NotAllowedError" })).toEqual({ stage, error: "NotAllowedError" });
  });

  it.each([undefined, null, {}, { stage: "network", error: "x" }, { stage: "camera" }, { stage: "camera", error: 3 }])("rejects %j", (raw) =>
    expect(parseGazeError(raw)).toBeNull(),
  );
});

describe("parseCalibrateFailed", () => {
  it("accepts an error string", () => expect(parseCalibrateFailed({ error: "no face" })).toEqual({ error: "no face" }));

  it.each([undefined, null, {}, { error: null }, { error: 1 }])("rejects %j", (raw) => expect(parseCalibrateFailed(raw)).toBeNull());
});

describe("parseBlocked", () => {
  it("accepts a host string, including the unparseable marker", () => {
    expect(parseBlocked({ host: "odml.pa.googleapis.com" })).toEqual({ host: "odml.pa.googleapis.com" });
    expect(parseBlocked({ host: "(unparseable)" })).toEqual({ host: "(unparseable)" });
  });

  it("caps the length at the longest DNS name", () => {
    expect(MAX_BLOCKED_HOST_LENGTH).toBe(253);
    expect(parseBlocked({ host: "a".repeat(MAX_BLOCKED_HOST_LENGTH) })).not.toBeNull();
    expect(parseBlocked({ host: "a".repeat(MAX_BLOCKED_HOST_LENGTH + 1) })).toBeNull();
  });

  it.each([undefined, null, "odml.pa.googleapis.com", {}, { host: null }, { host: 1 }, { host: ["x"] }])("rejects %j", (raw) =>
    expect(parseBlocked(raw)).toBeNull(),
  );
});

describe("parseAimCommand", () => {
  it("accepts end and recalibrate", () => {
    expect(parseAimCommand({ command: "end" })).toEqual({ command: "end" });
    expect(parseAimCommand({ command: "recalibrate" })).toEqual({ command: "recalibrate" });
  });

  it.each([undefined, null, "end", {}, { command: "open" }, { command: 1 }])("rejects %j", (raw) => expect(parseAimCommand(raw)).toBeNull());
});
