// Pointer maths for head-pointing gaze mode, ported from the spike probe (spike/gaze/gaze.js).
// Runs in the overlay page (bundled by esbuild into a browser page): no node or electron imports,
// a type-only import of DesktopIcon is fine since it is erased at compile time.
import type { DesktopIcon } from "./icons";
import type { Point } from "../screen/point";

// ---------- probe constants (unchanged; "no new tuning in v1") ----------

/** Weight of the newest frame in the live pointer's exponential smoothing. */
export const SMOOTH = 0.3;
/** Regularisation added to every non-intercept term of the ridge fit (on standardised features). */
export const RIDGE = 1;
/** How long the recentre dot is sampled for, once per activation (drift correction). */
export const RECENTRE_MS = 1000;
/** Time given for the eyes/head to reach a new calibration dot before sampling starts. */
export const SETTLE_MS = 900;
/** Sampling time per calibration dot. */
export const SAMPLE_MS = 1000;
/** Fewer valid frames than this at a dot means the dot is retried; also the floor for a usable fit (see `fitHead`). */
export const MIN_SAMPLES = 8;
/** "Point your nose" calibration dots, as fractions of the window (fx, fy). */
export const HEAD_CAL: [number, number][] = [
  [0.5, 0.5],
  [0.15, 0.15],
  [0.85, 0.15],
  [0.15, 0.85],
  [0.85, 0.85],
];
/** Below this, a Gaussian elimination pivot is treated as zero (see `gauss`'s singularity guard). */
const SINGULARITY_EPS = 1e-9;

// ---------- shared types ----------

/** Lives in core/screen/point (the click/move engine shares it); re-exported for the gaze code. */
export type { Point };

// ---------- head angles ----------

/**
 * [m[8], m[9]] from the face transform matrix (a 16-number column-major 4×4): the sideways and
 * vertical parts of the face's forward direction. Null when the matrix is missing or the wrong
 * shape (no face this frame, or a malformed message).
 */
export function headAngles(matrixData: number[] | null | undefined): [number, number] | null {
  if (!Array.isArray(matrixData) || matrixData.length !== 16) return null;
  return [matrixData[8]!, matrixData[9]!];
}

// ---------- ridge fit (serialisable) ----------

export interface HeadSample {
  /** Head-angle features for this sample, e.g. `[m[8], m[9]]`. */
  f: number[];
  /** The screen point (window px) the subject was pointing at when this sample was taken. */
  x: number;
  y: number;
}

/** A fitted ridge regression, as plain numbers so it can be saved to gaze-calibration.json and reloaded. */
export interface HeadFit {
  mean: number[];
  std: number[];
  /** wx[0]/wy[0] is the intercept; wx[i+1]/wy[i+1] is the weight for standardised feature i. */
  wx: number[];
  wy: number[];
}

/** Solves `Ax = b` by Gaussian elimination with partial pivoting. Never mutates its inputs. */
function gauss(inA: number[][], inB: number[]): number[] {
  const n = inB.length;
  const A = inA.map((row) => row.slice());
  const b = inB.slice();
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r]![c]!) > Math.abs(A[p]![c]!)) p = r;
    [A[c], A[p]] = [A[p]!, A[c]!];
    [b[c], b[p]] = [b[p]!, b[c]!];
    // With RIDGE > 0 fixed and at least one sample, A is provably positive definite (every diagonal
    // term is either a sample count or has RIDGE added), so this pivot is never ~0 in practice. The
    // check is a safety net only, so a future change to RIDGE cannot silently turn into a NaN fit.
    if (Math.abs(A[c]![c]!) < SINGULARITY_EPS) throw new Error("gaze fit: singular system (unreachable with RIDGE > 0 and >=1 sample)");
    for (let r = c + 1; r < n; r++) {
      const f = A[r]![c]! / A[c]![c]!;
      for (let j = c; j < n; j++) A[r]![j] -= f * A[c]![j]!;
      b[r] -= f * b[c]!;
    }
  }
  const x = Array(n).fill(0) as number[];
  for (let r = n - 1; r >= 0; r--) {
    let sum = 0;
    for (let j = r + 1; j < n; j++) sum += A[r]![j]! * x[j]!;
    x[r] = (b[r]! - sum) / A[r]![r]!;
  }
  return x;
}

function standardisedRow(f: number[], mean: number[], std: number[]): number[] {
  return [1, ...f.map((v, i) => (v - mean[i]!) / std[i]!)];
}

/**
 * Ridge regression from head-angle features to screen pixels: standardises each feature, then
 * regularises every non-intercept term (RIDGE), solved by Gaussian elimination — the probe's `fit`,
 * unchanged, but returning plain numbers instead of a closure so the result is JSON-serialisable
 * (see `predict`, and `calibration.ts` which saves this to disk).
 *
 * Returns null when there are fewer than MIN_SAMPLES samples: too few to trust regardless of how
 * they are distributed across the calibration dots — the probe's own floor for a single dot.
 * Never returns NaN: given at least MIN_SAMPLES samples, the normal-equations matrix is always
 * positive definite (see `gauss`), even for degenerate input (e.g. every sample identical), which
 * instead yields a valid but constant fit.
 */
export function fitHead(samples: HeadSample[]): HeadFit | null {
  if (samples.length < MIN_SAMPLES) return null;
  const k = samples[0]!.f.length;
  const mean = Array(k).fill(0) as number[];
  const variance = Array(k).fill(0) as number[];
  for (const s of samples) s.f.forEach((v, i) => (mean[i] += v / samples.length));
  for (const s of samples) s.f.forEach((v, i) => (variance[i] += ((v - mean[i]!) ** 2) / samples.length));
  const std = variance.map((v) => Math.sqrt(v) || 1);
  const X = samples.map((s) => standardisedRow(s.f, mean, std));
  const n = k + 1;
  const A = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => X.reduce((sum, r) => sum + r[i]! * r[j]!, 0) + (i === j && i > 0 ? RIDGE : 0)),
  );
  const solveFor = (target: (s: HeadSample) => number): number[] =>
    gauss(
      A,
      Array.from({ length: n }, (_, i) => X.reduce((sum, r, s) => sum + r[i]! * target(samples[s]!), 0)),
    );
  return { mean, std, wx: solveFor((s) => s.x), wy: solveFor((s) => s.y) };
}

/** Applies a fitted regression to a fresh feature vector. */
export function predict(fit: HeadFit, features: number[]): Point {
  const row = standardisedRow(features, fit.mean, fit.std);
  const dot = (w: number[]): number => row.reduce((sum, v, i) => sum + v * w[i]!, 0);
  return { x: dot(fit.wx), y: dot(fit.wy) };
}

// ---------- smoothing ----------

/** Exponential smoothing toward `next`; `alpha` is the weight of the newest frame. First frame (`prev` null) returns `next` unchanged. */
export function smooth(prev: Point | null, next: Point, alpha: number): Point {
  if (!prev) return next;
  return { x: prev.x + alpha * (next.x - prev.x), y: prev.y + alpha * (next.y - prev.y) };
}

// ---------- recentre (drift correction) ----------

/** Average miss of `predictions` from `centre`; `{x:0,y:0}` (no correction) when there are no predictions. */
export function recentreOffset(predictions: Point[], centre: Point): Point {
  if (predictions.length === 0) return { x: 0, y: 0 };
  const mean = {
    x: predictions.reduce((s, p) => s + p.x, 0) / predictions.length,
    y: predictions.reduce((s, p) => s + p.y, 0) / predictions.length,
  };
  return { x: mean.x - centre.x, y: mean.y - centre.y };
}

/** Applies a recentre offset to a prediction: the offset is the average miss, so it is subtracted. */
export function applyOffset(prediction: Point, offset: Point): Point {
  return { x: prediction.x - offset.x, y: prediction.y - offset.y };
}

// ---------- nearest icon ----------

/** Index of the icon whose centre is closest to `point`; -1 when `icons` is empty. Ties keep the earliest icon. */
export function nearestIcon(icons: DesktopIcon[], point: Point): number {
  let best = -1;
  let bestDistance = Infinity;
  icons.forEach((icon, i) => {
    const d = Math.hypot(icon.x - point.x, icon.y - point.y);
    if (d < bestDistance) {
      best = i;
      bestDistance = d;
    }
  });
  return best;
}
