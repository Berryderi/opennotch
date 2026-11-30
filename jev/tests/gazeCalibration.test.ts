import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { calibrationFile, loadCalibration, parseCalibration, saveCalibration, type Calibration } from "../src/core/gaze/calibration";
import { nullLogger, type Logger } from "../src/core/log";

const tmpFile = (): string => path.join(mkdtempSync(path.join(os.tmpdir(), "jl-gaze-cal-")), "gaze-calibration.json");

const VALID: Calibration = {
  version: 1,
  fit: { mean: [0.1, 0.2], std: [1, 1], wx: [960, 100, 5], wy: [540, -5, 80] },
  screen: { width: 1920, height: 1080 },
};

describe("calibrationFile", () => {
  it("names gaze-calibration.json under the given appData dir", () => {
    expect(calibrationFile("C:\\Users\\user\\AppData\\Roaming\\jev-launcher")).toBe(
      path.join("C:\\Users\\user\\AppData\\Roaming\\jev-launcher", "gaze-calibration.json"),
    );
  });
});

describe("saveCalibration / loadCalibration round trip", () => {
  it("saves and reloads an identical calibration", () => {
    const file = tmpFile();
    saveCalibration(file, VALID);
    expect(existsSync(file)).toBe(true);
    expect(loadCalibration(file, nullLogger)).toEqual(VALID);
  });

  it("writes atomically via a .tmp file that is renamed into place (no leftover .tmp)", () => {
    const file = tmpFile();
    saveCalibration(file, VALID);
    expect(existsSync(`${file}.tmp`)).toBe(false);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(VALID);
  });
});

describe("loadCalibration", () => {
  it("returns null silently (no log) when the file does not exist", () => {
    const events: string[] = [];
    const log: Logger = { ...nullLogger, warn: (e) => events.push(e), error: (e) => events.push(e) };
    expect(loadCalibration(tmpFile(), log)).toBeNull();
    expect(events).toEqual([]);
  });

  it("returns null and logs gaze_calibration_invalid on corrupt JSON", () => {
    const file = tmpFile();
    writeFileSync(file, "{ not json");
    const events: string[] = [];
    const log: Logger = { ...nullLogger, warn: (e) => events.push(e) };
    expect(loadCalibration(file, log)).toBeNull();
    expect(events).toEqual(["gaze_calibration_invalid"]);
  });

  it("returns null and logs on the wrong version", () => {
    const file = tmpFile();
    writeFileSync(file, JSON.stringify({ ...VALID, version: 2 }));
    const events: string[] = [];
    const log: Logger = { ...nullLogger, warn: (e) => events.push(e) };
    expect(loadCalibration(file, log)).toBeNull();
    expect(events).toEqual(["gaze_calibration_invalid"]);
  });

  it("returns null and logs on a wrong array length (wx missing the intercept term)", () => {
    const file = tmpFile();
    writeFileSync(file, JSON.stringify({ ...VALID, fit: { ...VALID.fit, wx: [100, 5] } }));
    const events: string[] = [];
    const log: Logger = { ...nullLogger, warn: (e) => events.push(e) };
    expect(loadCalibration(file, log)).toBeNull();
    expect(events).toEqual(["gaze_calibration_invalid"]);
  });
});

describe("parseCalibration", () => {
  it("accepts a well-formed calibration", () => {
    expect(parseCalibration(VALID)).toEqual(VALID);
  });

  it("rejects a non-finite weight (NaN cannot round-trip through JSON, so this validates the direct object the way an IPC message would arrive)", () => {
    expect(parseCalibration({ ...VALID, fit: { ...VALID.fit, wx: [960, NaN, 5] } })).toBeNull();
  });

  it("rejects a missing or malformed screen size", () => {
    expect(parseCalibration({ ...VALID, screen: { width: 1920 } })).toBeNull();
    expect(parseCalibration({ ...VALID, screen: undefined })).toBeNull();
  });

  it("keeps only the known numeric fields: extra keys (strings included) never reach the saved file", () => {
    const withExtras = {
      ...VALID,
      note: "from the page",
      fit: { ...VALID.fit, label: "hello", extra: { deep: "x" } },
      screen: { ...VALID.screen, name: "DISPLAY1" },
    };
    expect(parseCalibration(withExtras)).toStrictEqual(VALID);
  });

  it("returns copies of the arrays, not the caller's own", () => {
    const input = structuredClone(VALID);
    const parsed = parseCalibration(input)!;
    input.fit.mean[0] = 99;
    input.fit.wx.push(1);
    expect(parsed).toStrictEqual(VALID);
  });

  it("accepts up to 8 features and rejects more (head features are 2; arrays are otherwise unbounded)", () => {
    const fitOf = (k: number) => ({ mean: Array(k).fill(0), std: Array(k).fill(1), wx: Array(k + 1).fill(1), wy: Array(k + 1).fill(1) });
    expect(parseCalibration({ ...VALID, fit: fitOf(8) })).not.toBeNull();
    expect(parseCalibration({ ...VALID, fit: fitOf(9) })).toBeNull();
    expect(parseCalibration({ ...VALID, fit: fitOf(100_000) })).toBeNull();
  });

  it("rejects non-objects", () => {
    expect(parseCalibration(null)).toBeNull();
    expect(parseCalibration("nope")).toBeNull();
    expect(parseCalibration(42)).toBeNull();
  });
});
