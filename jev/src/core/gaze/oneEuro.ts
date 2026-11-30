// The One Euro filter (Casiez, Roussel, Vogel 2012), per axis: an adaptive low-pass for noisy pointing signals.
// Heavy smoothing while the signal is nearly still (kills the head-tracking jitter), light while it moves fast (no lag
// on a deliberate move). Pure and browser-safe; the caller passes the frame time, so nothing here reads a clock.
import type { Point } from "./pointer";

export interface OneEuroParams {
  /** Cutoff while the signal is still (Hz): lower is steadier at rest. */
  minCutoffHz: number;
  /** How fast the cutoff grows with speed (Hz per px/s): higher is quicker on a move, but lets more jitter through. */
  beta: number;
  /** Cutoff of the speed estimate itself (Hz). */
  dCutoffHz: number;
}

/** A frame time of zero or less (a repeated timestamp) is treated as this long, so no division by zero. */
const MIN_DT_S = 0.001;
const MS_PER_SECOND = 1000;
/** The start-up averaging stops widening after this many samples (about 1.5 s at 30 fps). */
const WARMUP_SAMPLES = 45;

/** Weight of the newest sample for a low-pass at `cutoffHz` sampled every `dtS` seconds. */
function alphaFor(cutoffHz: number, dtS: number): number {
  const tau = 1 / (2 * Math.PI * cutoffHz);
  return 1 / (1 + tau / dtS);
}

class Axis {
  private prev: { x: number; dx: number; tMs: number } | null = null;
  /** Samples taken so far. */
  private count = 0;

  constructor(private readonly params: OneEuroParams) {}

  filter(x: number, tMs: number): number {
    const last = this.prev;
    if (!last) {
      this.prev = { x, dx: 0, tMs };
      this.count = 1;
      return x;
    }
    const dtS = Math.max((tMs - last.tMs) / MS_PER_SECOND, MIN_DT_S);
    const rawSpeed = (x - last.x) / dtS;
    const aD = alphaFor(this.params.dCutoffHz, dtS);
    const speed = last.dx + aD * (rawSpeed - last.dx);
    const cutoff = this.params.minCutoffHz + this.params.beta * Math.abs(speed);
    // A cutoff this low would hold the first, noisy sample for seconds. The weight is therefore never below that of a plain
    // running mean of the first WARMUP_SAMPLES samples (1 / (n + 1)), which averages the start out instead of anchoring on it.
    const warm = this.count + 1 <= WARMUP_SAMPLES ? 1 / (this.count + 1) : 0;
    const a = Math.max(alphaFor(cutoff, dtS), warm);
    this.count++;
    const out = last.x + a * (x - last.x);
    this.prev = { x: out, dx: speed, tMs };
    return out;
  }
}

/** A two-axis One Euro filter. The first sample passes through unchanged. */
export class OneEuroFilter {
  private x: Axis;
  private y: Axis;

  constructor(private readonly params: OneEuroParams) {
    this.x = new Axis(params);
    this.y = new Axis(params);
  }

  /** Forgets the past: the next sample passes through unchanged (the signal was lost and has come back somewhere else). */
  reset(): void {
    this.x = new Axis(this.params);
    this.y = new Axis(this.params);
  }

  filter(p: Point, tMs: number): Point {
    return { x: this.x.filter(p.x, tMs), y: this.y.filter(p.y, tMs) };
  }
}
