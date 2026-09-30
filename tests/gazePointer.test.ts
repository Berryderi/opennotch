import { describe, expect, it } from "vitest";
import type { DesktopIcon } from "../src/core/gaze/icons";
import {
  applyOffset,
  fitHead,
  HEAD_CAL,
  headAngles,
  MIN_SAMPLES,
  nearestIcon,
  predict,
  RECENTRE_MS,
  recentreOffset,
  RIDGE,
  SAMPLE_MS,
  SETTLE_MS,
  smooth,
  SMOOTH,
  type HeadSample,
  type Point,
} from "../src/core/gaze/pointer";

const W = 1920;
const H = 1080;

function target(fx: number, fy: number): Point {
  return { x: fx * W, y: fy * H };
}

function icon(name: string, x: number, y: number): DesktopIcon {
  return { name, path: `C:\\Users\\user\\Desktop\\${name}.lnk`, x, y, w: 32, h: 32 };
}

describe("probe constants", () => {
  it("carries the probe's values unchanged (no new tuning in v1)", () => {
    expect(SMOOTH).toBe(0.3);
    expect(RIDGE).toBe(1);
    expect(RECENTRE_MS).toBe(1000);
    expect(SETTLE_MS).toBe(900);
    expect(SAMPLE_MS).toBe(1000);
    expect(MIN_SAMPLES).toBe(8);
    expect(HEAD_CAL).toEqual([
      [0.5, 0.5],
      [0.15, 0.15],
      [0.85, 0.15],
      [0.15, 0.85],
      [0.85, 0.85],
    ]);
  });
});

describe("headAngles", () => {
  it("reads m[8] and m[9] from a 16-number matrix", () => {
    const m = Array.from({ length: 16 }, (_, i) => i * 10);
    expect(headAngles(m)).toEqual([80, 90]);
  });

  it("returns null when the matrix is missing or the wrong length", () => {
    expect(headAngles(null)).toBeNull();
    expect(headAngles(undefined)).toBeNull();
    expect(headAngles([1, 2, 3])).toBeNull();
  });
});

describe("fitHead / predict", () => {
  // A known affine map from head-angle features (u, v) to screen pixels, exercised at the 5
  // HEAD_CAL points (the probe's own calibration dots) plus a few noisy repeats per dot, the way
  // real calibration samples look (small measurement noise around a fixed target).
  const toFeature = (t: Point): [number, number] => [(t.x - W / 2) / 1000, (t.y - H / 2) / 600];

  function calibrationSamples(noiseAmplitude: number): HeadSample[] {
    // Deterministic pseudo-noise so the test is reproducible without a real RNG dependency.
    let seed = 42;
    const noise = (): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return (seed / 2147483648 - 0.5) * 2 * noiseAmplitude;
    };
    return HEAD_CAL.flatMap(([fx, fy]) => {
      const t = target(fx!, fy!);
      const [u, v] = toFeature(t);
      return Array.from({ length: 10 }, () => ({ f: [u! + noise(), v! + noise()], x: t.x, y: t.y }));
    });
  }

  it("recovers the known map within a justified tolerance at each calibration point", () => {
    const fit = fitHead(calibrationSamples(0.01));
    expect(fit).not.toBeNull();
    for (const [fx, fy] of HEAD_CAL) {
      const t = target(fx!, fy!);
      const p = predict(fit!, toFeature(t));
      // Ridge (=1) shrinks weights on standardised features (sum-of-squares ~50 from 10
      // samples/dot x 5 dots): measured error at the 4 corner dots is ~15-17px (the centre dot is
      // near-exact, since it sits at the feature mean). 40px keeps ~2x headroom over that measured
      // bias without hiding a real regression in the maths.
      expect(p.x).toBeGreaterThan(t.x - 40);
      expect(p.x).toBeLessThan(t.x + 40);
      expect(p.y).toBeGreaterThan(t.y - 40);
      expect(p.y).toBeLessThan(t.y + 40);
    }
  });

  it("round-trips through JSON with identical predictions", () => {
    const fit = fitHead(calibrationSamples(0.01))!;
    const revived = JSON.parse(JSON.stringify(fit));
    const [u, v] = toFeature(target(0.5, 0.5));
    expect(predict(revived, [u!, v!])).toEqual(predict(fit, [u!, v!]));
  });

  it("returns null for too few samples", () => {
    const samples: HeadSample[] = Array.from({ length: MIN_SAMPLES - 1 }, () => ({ f: [0, 0], x: 1, y: 1 }));
    expect(fitHead(samples)).toBeNull();
  });

  it("never returns NaN for degenerate input (every sample identical)", () => {
    const samples: HeadSample[] = Array.from({ length: MIN_SAMPLES }, () => ({ f: [0.2, 0.3], x: 500, y: 300 }));
    const fit = fitHead(samples);
    expect(fit).not.toBeNull();
    for (const arr of [fit!.mean, fit!.std, fit!.wx, fit!.wy]) {
      for (const v of arr) expect(Number.isFinite(v)).toBe(true);
    }
    // Documented consequence: with no variation to learn from, ridge regularisation collapses the
    // fit to the (finite) constant it was trained on, for any input.
    expect(predict(fit!, [999, -999])).toEqual({ x: 500, y: 300 });
  });
});

describe("smooth", () => {
  it("returns the point unchanged on the first frame (prev null)", () => {
    expect(smooth(null, { x: 10, y: 20 }, SMOOTH)).toEqual({ x: 10, y: 20 });
  });

  it("converges toward a fixed target over repeated steps", () => {
    let p: Point | null = { x: 0, y: 0 };
    const fixedTarget = { x: 100, y: -50 };
    for (let i = 0; i < 100; i++) p = smooth(p, fixedTarget, SMOOTH);
    expect(p!.x).toBeCloseTo(fixedTarget.x, 5);
    expect(p!.y).toBeCloseTo(fixedTarget.y, 5);
  });
});

describe("recentreOffset / applyOffset", () => {
  it("is the average miss from centre", () => {
    const centre = { x: 960, y: 540 };
    const predictions = [
      { x: 970, y: 545 },
      { x: 980, y: 535 },
    ];
    expect(recentreOffset(predictions, centre)).toEqual({ x: 15, y: 0 });
  });

  it("is zero when there are no predictions", () => {
    expect(recentreOffset([], { x: 960, y: 540 })).toEqual({ x: 0, y: 0 });
  });

  it("applyOffset subtracts the offset from a prediction", () => {
    expect(applyOffset({ x: 970, y: 545 }, { x: 15, y: 0 })).toEqual({ x: 955, y: 545 });
  });
});

describe("nearestIcon", () => {
  it("picks the closest centre", () => {
    const icons = [icon("Far", 1000, 1000), icon("Near", 100, 100), icon("Mid", 500, 500)];
    expect(nearestIcon(icons, { x: 110, y: 90 })).toBe(1);
  });

  it("returns -1 for an empty list", () => {
    expect(nearestIcon([], { x: 0, y: 0 })).toBe(-1);
  });

  it("keeps the first icon on a tie", () => {
    const icons = [icon("A", 0, 0), icon("B", 200, 0)];
    expect(nearestIcon(icons, { x: 100, y: 0 })).toBe(0);
  });
});
