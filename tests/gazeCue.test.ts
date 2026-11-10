import { describe, expect, it } from "vitest";
import { cueAnchor, cueHolds } from "../src/core/gaze/cue";

describe("cueAnchor", () => {
  it("sits on the snapped item", () => {
    const rect = { x: -1000, y: 100, w: 24, h: 24 };
    expect(cueAnchor(rect, { x: -988, y: 112 }, 48)).toBe(rect);
  });
  it("with nothing snapped, is a square centred on the pointer", () => {
    expect(cueAnchor(null, { x: 100, y: 200 }, 48)).toEqual({ x: 76, y: 176, w: 48, h: 48 });
  });
});

describe("cueHolds", () => {
  const anchor = { x: 0, y: 0, w: 24, h: 24 };
  it("holds on the anchor and within the margin", () => {
    expect(cueHolds(anchor, { x: 12, y: 12 }, 8)).toBe(true);
    expect(cueHolds(anchor, { x: 32, y: 12 }, 8)).toBe(true);
  });
  it("is cancelled once the pointer is farther off than the margin", () => {
    expect(cueHolds(anchor, { x: 33, y: 12 }, 8)).toBe(false);
  });
});
