import { describe, expect, it } from "vitest";
import { ONE_EURO_BETA, ONE_EURO_D_CUTOFF_HZ, ONE_EURO_MIN_CUTOFF_HZ } from "../src/core/gaze/cursorTuning";
import { OneEuroFilter } from "../src/core/gaze/oneEuro";
import { smooth, SMOOTH, type Point } from "../src/core/gaze/pointer";

const PARAMS = { minCutoffHz: ONE_EURO_MIN_CUTOFF_HZ, beta: ONE_EURO_BETA, dCutoffHz: ONE_EURO_D_CUTOFF_HZ };
const FRAME_MS = 33; // 30 fps

describe("OneEuroFilter", () => {
  it("passes the first sample through unchanged", () => {
    expect(new OneEuroFilter(PARAMS).filter({ x: 120, y: -40 }, 0)).toEqual({ x: 120, y: -40 });
  });

  it("holds a constant signal exactly", () => {
    const f = new OneEuroFilter(PARAMS);
    let out = { x: 0, y: 0 };
    for (let i = 0; i < 100; i++) out = f.filter({ x: 300, y: 200 }, i * FRAME_MS);
    expect(out.x).toBeCloseTo(300, 9);
    expect(out.y).toBeCloseTo(200, 9);
  });

  it("follows a fast move with a light filter and a slow one with a heavy filter", () => {
    const lag = (pxPerFrame: number): number => {
      const f = new OneEuroFilter(PARAMS);
      let out = { x: 0, y: 0 };
      for (let i = 0; i < 60; i++) out = f.filter({ x: pxPerFrame * i, y: 0 }, i * FRAME_MS);
      return pxPerFrame * 59 - out.x;
    };
    // lag as a fraction of the distance travelled
    expect(lag(40) / (40 * 59)).toBeLessThan(lag(1) / 59);
  });

  it("averages the start: the second sample is the mean of the first two, not an anchor on the first", () => {
    const f = new OneEuroFilter(PARAMS);
    f.filter({ x: 0, y: 0 }, 0);
    expect(f.filter({ x: 40, y: 0 }, FRAME_MS).x).toBeCloseTo(20, 6);
  });

  it("reset forgets the past: the next sample passes through", () => {
    const f = new OneEuroFilter(PARAMS);
    for (let i = 0; i < 20; i++) f.filter({ x: 0, y: 0 }, i * FRAME_MS);
    f.reset();
    expect(f.filter({ x: 77, y: 5 }, 20 * FRAME_MS)).toEqual({ x: 77, y: 5 });
  });

  it("survives a repeated timestamp", () => {
    const f = new OneEuroFilter(PARAMS);
    f.filter({ x: 0, y: 0 }, 100);
    const out = f.filter({ x: 10, y: 10 }, 100);
    expect(Number.isFinite(out.x) && Number.isFinite(out.y)).toBe(true);
  });
});

// ---------- before / after, with the simulation's head-noise model (tests/gazeCursorSim.test.ts: white 28 px, wander 9 px, 30 fps) ----------

const WHITE_PX = 28;
const WANDER_PX = 9;
const WANDER_KEEP = 0.97;
const SEEDS = 8;
const FRAMES = 900; // 30 s
const SETTLE_FRAMES = 60;

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const gaussian = (r: () => number) => (): number => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());

type Filter = (p: Point, tMs: number) => Point;
const ema = (): Filter => {
  let prev: Point | null = null;
  return (p) => (prev = smooth(prev, p, SMOOTH));
};
const oneEuro = (): Filter => {
  const f = new OneEuroFilter(PARAMS);
  return (p, t) => f.filter(p, t);
};

/** A head resting on one point: RMS of the output around the truth, and the frame-to-frame step (what the eye sees as shaking). */
function resting(make: () => Filter, wander: number): { rms: number; step: number } {
  let sq = 0;
  let stepSq = 0;
  let n = 0;
  for (let seed = 1; seed <= SEEDS; seed++) {
    const g = gaussian(rng(seed));
    const filter = make();
    const k = Math.sqrt(1 - WANDER_KEEP * WANDER_KEEP) * wander;
    let w = { x: 0, y: 0 };
    let prev: Point | null = null;
    for (let i = 0; i < FRAMES; i++) {
      w = { x: WANDER_KEEP * w.x + k * g(), y: WANDER_KEEP * w.y + k * g() };
      const out = filter({ x: w.x + WHITE_PX * g(), y: w.y + WHITE_PX * g() }, i * FRAME_MS);
      if (i >= SETTLE_FRAMES) {
        sq += out.x ** 2 + out.y ** 2;
        if (prev) stepSq += (out.x - prev.x) ** 2 + (out.y - prev.y) ** 2;
        n += 2;
      }
      prev = out;
    }
  }
  return { rms: Math.sqrt(sq / n), step: Math.sqrt(stepSq / n) };
}

/** A head move of `px` over `durMs` (minimum-jerk), noise-free: ms from the move's start until the output has covered 90 %. */
function timeTo90(make: () => Filter, px: number, durMs: number): number {
  const filter = make();
  const rest = 30;
  for (let i = 0; i < rest; i++) filter({ x: 0, y: 0 }, i * FRAME_MS);
  for (let i = 0; i < 90; i++) {
    const t = i * FRAME_MS;
    const u = Math.min(1, t / durMs);
    const out = filter({ x: px * (u * u * u * (10 - 15 * u + 6 * u * u)), y: 0 }, (rest + i) * FRAME_MS);
    if (out.x >= 0.9 * px) return t;
  }
  return Number.POSITIVE_INFINITY;
}

describe("head pointer filter: One Euro against the old 0.3 smoothing", () => {
  const jitterBefore = resting(ema, 0);
  const jitterAfter = resting(oneEuro, 0);
  const fullBefore = resting(ema, WANDER_PX);
  const fullAfter = resting(oneEuro, WANDER_PX);
  const fast = { before: timeTo90(ema, 800, 150), after: timeTo90(oneEuro, 800, 150) };
  const jump = { before: timeTo90(ema, 800, 1), after: timeTo90(oneEuro, 800, 1) };
  const slow = { before: timeTo90(ema, 800, 2000), after: timeTo90(oneEuro, 800, 2000) };

  it(`resting jitter (white head noise ${WHITE_PX} px): ${jitterBefore.rms.toFixed(1)} px RMS before, ${jitterAfter.rms.toFixed(1)} px after (bar: at most a quarter)`, () => {
    expect(jitterAfter.rms).toBeLessThanOrEqual(jitterBefore.rms / 4);
  });

  it(`frame-to-frame shake: ${jitterBefore.step.toFixed(2)} px per frame before, ${jitterAfter.step.toFixed(2)} px after`, () => {
    expect(jitterAfter.step).toBeLessThan(jitterBefore.step / 4);
  });

  it(`with the slow wander too (${WANDER_PX} px): ${fullBefore.rms.toFixed(1)} px RMS before, ${fullAfter.rms.toFixed(1)} px after (the wander is below the filter's cutoff; it is the re-centre's job)`, () => {
    expect(fullAfter.rms).toBeLessThan(fullBefore.rms);
  });

  it(`an 800 px head move (150 ms) is 90 % done in ${fast.after} ms (was ${fast.before} ms); bar: 400 ms`, () => {
    expect(fast.after).toBeLessThanOrEqual(400);
    expect(jump.after).toBeLessThanOrEqual(400);
  });

  it("reports the cost: a slow 800 px drift over 2 s", () => {
    console.log(
      "One Euro vs EMA 0.3 (sim head noise: white %dpx, wander %dpx, 30 fps)\n" +
        "  resting jitter, white only:   %s px RMS -> %s px RMS (%sx steadier); frame-to-frame %s -> %s px\n" +
        "  resting incl. slow wander:    %s px RMS -> %s px RMS\n" +
        "  800 px move, 90%% done:        150 ms move %s -> %s ms; instant jump %s -> %s ms; slow 2 s drift %s -> %s ms",
      WHITE_PX,
      WANDER_PX,
      jitterBefore.rms.toFixed(2),
      jitterAfter.rms.toFixed(2),
      (jitterBefore.rms / jitterAfter.rms).toFixed(1),
      jitterBefore.step.toFixed(2),
      jitterAfter.step.toFixed(2),
      fullBefore.rms.toFixed(2),
      fullAfter.rms.toFixed(2),
      fast.before,
      fast.after,
      jump.before,
      jump.after,
      slow.before,
      slow.after,
    );
    expect(Number.isFinite(slow.after)).toBe(true);
  });
});
