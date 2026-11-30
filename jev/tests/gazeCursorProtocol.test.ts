import { describe, expect, it } from "vitest";
import { parseCursorCalibrated, parsePoint } from "../src/core/gaze/cursorProtocol";

describe("parsePoint", () => {
  it("reads a point, negative coordinates included, or null for no face", () => {
    expect(parsePoint({ at: { x: -1500.5, y: 3 } })).toEqual({ at: { x: -1500.5, y: 3 } });
    expect(parsePoint({ at: null })).toEqual({ at: null });
  });

  it("keeps only x and y", () => {
    expect(parsePoint({ at: { x: 1, y: 2, name: "a" } })).toEqual({ at: { x: 1, y: 2 } });
  });

  it.each([
    ["no point", {}],
    ["a string coordinate", { at: { x: "1", y: 2 } }],
    ["NaN", { at: { x: Number.NaN, y: 2 } }],
    ["infinity", { at: { x: 1, y: Number.NEGATIVE_INFINITY } }],
    ["a coordinate far off any screen", { at: { x: 2_000_000, y: 0 } }],
    ["not an object", "point"],
  ])("refuses %s", (_what, raw) => {
    expect(parsePoint(raw)).toBeNull();
  });
});

describe("parseCursorCalibrated", () => {
  const fit = { mean: [0, 0], std: [1, 1], wx: [1, 0, 0], wy: [0, 1, 0] };
  it("rebuilds a valid fit, dropping anything else", () => {
    expect(parseCursorCalibrated({ fit: { ...fit, extra: 1 }, screen: "x" })).toEqual({ fit });
  });
  it("refuses a malformed fit", () => {
    expect(parseCursorCalibrated({ fit: { mean: [0], std: [1], wx: [1], wy: [0, 1] } })).toBeNull();
    expect(parseCursorCalibrated(null)).toBeNull();
  });
});
