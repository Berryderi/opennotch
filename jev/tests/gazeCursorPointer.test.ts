import { describe, expect, it } from "vitest";
import { CursorPointer } from "../src/core/gaze/cursorPointer";
import { NO_FACE_MS } from "../src/core/gaze/pageLogic";

/** x = 1000·m8, y = 1000·m9 (standardised with mean 0 and std 1, so unchanged). */
const FIT = { mean: [0, 0], std: [1, 1], wx: [0, 1000, 0], wy: [0, 0, 1000] };

describe("CursorPointer", () => {
  it("sends where the head points minus the re-centre offset on the first frame, then a filtered point between the last one and the raw one", () => {
    const p = new CursorPointer(FIT, { x: 10, y: 20 }, 0, "linear");
    expect(p.frame(33, [-0.5, 0.2])).toEqual({ x: -510, y: 180 });
    const second = p.frame(66, [0.5, 0.2]) as { x: number; y: number };
    // the raw point is x = 490: the One Euro filter moves toward it, but not all the way in one frame (that is the steadiness)
    expect(second.x).toBeGreaterThan(-510);
    expect(second.x).toBeLessThan(490);
    expect(second.y).toBeCloseTo(180, 6);
  });

  it("stays quiet through a short face loss, sends null once after NO_FACE_MS, then points again", () => {
    const p = new CursorPointer(FIT, { x: 0, y: 0 }, 0, "linear");
    p.frame(10, [0, 0]);
    expect(p.frame(10 + NO_FACE_MS - 1, null)).toBeUndefined();
    expect(p.frame(10 + NO_FACE_MS, null)).toBeNull();
    expect(p.frame(10 + NO_FACE_MS + 33, null)).toBeUndefined();
    // a face again after a reported loss: the pointer restarts at the new point instead of crawling over from the old one
    expect(p.frame(10 + NO_FACE_MS + 66, [0.1, 0])).toEqual({ x: 100, y: 0 });
  });

  it("reports no face NO_FACE_MS after the start when no face was ever seen", () => {
    expect(new CursorPointer(FIT, { x: 0, y: 0 }, 100, "linear").frame(100 + NO_FACE_MS, null)).toBeNull();
  });

  it("uses the quadratic features when the fit was made with them", () => {
    const quadratic = { mean: [0, 0, 0, 0, 0], std: [1, 1, 1, 1, 1], wx: [0, 0, 0, 1000, 0, 0], wy: [0, 0, 0, 0, 0, 1000] };
    expect(new CursorPointer(quadratic, { x: 0, y: 0 }, 0, "quadratic").frame(1, [0.5, -0.4])).toEqual({ x: 250, y: -200 });
  });
});
