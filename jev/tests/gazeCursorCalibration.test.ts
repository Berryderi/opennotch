import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  calibrationDots,
  CURSOR_CALIBRATION_VERSION,
  cursorCalibrationFile,
  fitsLayout,
  loadCursorCalibration,
  parseCursorCalibration,
  saveCursorCalibration,
  type CursorCalibration,
} from "../src/core/gaze/cursorCalibration";
import { layoutFrom, type Rectangle } from "../src/core/screen/displays";
import { cursorFeatures, FEATURE_COUNT } from "../src/core/gaze/features";
import { nullLogger, type Logger } from "../src/core/log";

const identity = (r: Rectangle): Rectangle => r;
/** This PC: the secondary sits left of the primary, 3 px lower. */
const layout = layoutFrom(
  [
    { id: 2, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 },
    { id: 1, bounds: { x: -1920, y: 3, width: 1920, height: 1080 }, scaleFactor: 1 },
  ],
  2,
  identity,
);
const FIT = { mean: [0, 0], std: [1, 1], wx: [1, 0, 0], wy: [0, 1, 0] };
const CAL: CursorCalibration = {
  version: CURSOR_CALIBRATION_VERSION,
  terms: "linear",
  fit: FIT,
  displays: [
    { x: -1920, y: 3, w: 1920, h: 1080 },
    { x: 0, y: 0, w: 1920, h: 1080 },
  ],
};
const tmp = () => mkdtempSync(path.join(os.tmpdir(), "jl-curcal-"));

describe("cursorFeatures", () => {
  it("is the two head angles for a linear fit, plus squares and the product for a quadratic one", () => {
    expect(cursorFeatures([2, 3], "linear")).toEqual([2, 3]);
    expect(cursorFeatures([2, 3], "quadratic")).toEqual([2, 3, 4, 9, 6]);
    expect(cursorFeatures([2, 3], "linear")).toHaveLength(FEATURE_COUNT.linear);
    expect(cursorFeatures([2, 3], "quadratic")).toHaveLength(FEATURE_COUNT.quadratic);
  });
});

describe("calibrationDots", () => {
  it("puts icon mode's five dots on the primary, then five on the secondary, in physical px", () => {
    expect(calibrationDots(layout)).toEqual([
      { x: 960, y: 540 },
      { x: 288, y: 162 },
      { x: 1632, y: 162 },
      { x: 288, y: 918 },
      { x: 1632, y: 918 },
      { x: -960, y: 543 },
      { x: -1632, y: 165 },
      { x: -288, y: 165 },
      { x: -1632, y: 921 },
      { x: -288, y: 921 },
    ]);
  });

  it("has five dots with one display", () => {
    expect(calibrationDots(layout.filter((d) => d.primary))).toHaveLength(5);
  });
});

describe("fitsLayout", () => {
  it("fits the displays it was made on", () => {
    expect(fitsLayout(CAL, layout)).toBe(true);
  });
  it("doesn't fit once a display moved or went", () => {
    expect(fitsLayout({ ...CAL, displays: [CAL.displays[1]!] }, layout)).toBe(false);
    expect(fitsLayout({ ...CAL, displays: [{ x: -1920, y: 0, w: 1920, h: 1080 }, CAL.displays[1]!] }, layout)).toBe(false);
  });
  it("doesn't fit when it was made with other head features", () => {
    expect(fitsLayout({ ...CAL, terms: "quadratic", fit: { mean: [0, 0, 0, 0, 0], std: [1, 1, 1, 1, 1], wx: [0, 0, 0, 0, 0, 0], wy: [0, 0, 0, 0, 0, 0] } }, layout)).toBe(false);
  });
});

describe("parseCursorCalibration", () => {
  it("round-trips a valid calibration and drops extra keys", () => {
    expect(parseCursorCalibration({ ...CAL, extra: "x", fit: { ...FIT, name: "y" } })).toEqual(CAL);
  });
  it.each([
    ["an old version", { ...CAL, version: 0 }],
    ["unknown head features", { ...CAL, terms: "cubic" }],
    ["a fit with the wrong feature count", { ...CAL, terms: "quadratic" }],
    ["a malformed fit", { ...CAL, fit: { ...FIT, wx: [1, 0] } }],
    ["no displays", { ...CAL, displays: [] }],
    ["a display with no width", { ...CAL, displays: [{ x: 0, y: 0, w: 0, h: 1080 }] }],
    ["a display with a missing number", { ...CAL, displays: [{ x: 0, y: null, w: 1920, h: 1080 }] }],
    ["nine displays", { ...CAL, displays: Array.from({ length: 9 }, () => CAL.displays[0]) }],
    ["not an object", "calibration"],
  ])("refuses %s", (_what, raw) => {
    expect(parseCursorCalibration(raw)).toBeNull();
  });
});

describe("save and load", () => {
  it("saves and loads the same calibration", () => {
    const file = cursorCalibrationFile(tmp());
    saveCursorCalibration(file, CAL);
    expect(loadCursorCalibration(file, nullLogger)).toEqual(CAL);
    expect(path.basename(file)).toBe("gaze-cursor-calibration.json");
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(CAL);
  });
  it("is quiet about a missing file", () => {
    const warnings: string[] = [];
    const log: Logger = { info: () => {}, warn: (e) => warnings.push(e), error: (e) => warnings.push(e) };
    expect(loadCursorCalibration(cursorCalibrationFile(tmp()), log)).toBeNull();
    expect(warnings).toEqual([]);
  });
  it.each([
    ["{ nope", "invalid_json"],
    ['{"version":1}', "invalid_shape"],
  ])("says why it ignored %s", (content, reason) => {
    const file = cursorCalibrationFile(tmp());
    writeFileSync(file, content);
    const warnings: { event: string; data: Record<string, unknown> }[] = [];
    const log: Logger = { info: () => {}, warn: (event, data = {}) => warnings.push({ event, data }), error: () => {} };
    expect(loadCursorCalibration(file, log)).toBeNull();
    expect(warnings).toEqual([{ event: "gaze_calibration_invalid", data: { kind: "cursor", reason } }]);
  });
});
