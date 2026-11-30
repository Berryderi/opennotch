// Gaze cursor mode's calibration: where its dots go on every display, and the fit it saves. Kept apart from icon
// mode's gaze-calibration.json (calibration.ts): a cursor fit maps to physical px on the whole virtual desktop, an
// icon-mode fit to the primary display's window px. Main only (node:fs).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Logger } from "../log";
import { isValidFit } from "./calibration";
import { FIT_TERMS, SECONDARY_CAL, type FitTerms } from "./cursorTuning";
import { primaryOf, roundPoint, sameRects, type Layout, type Rect } from "../screen/displays";
import { FEATURE_COUNT } from "./features";
import { HEAD_CAL, type HeadFit, type Point } from "./pointer";

/** Bumped whenever the saved shape changes; a mismatch counts as no calibration. */
export const CURSOR_CALIBRATION_VERSION = 1;
/** More displays than this in a saved file is not a real layout. */
const MAX_DISPLAYS = 8;
const TERMS: readonly string[] = ["linear", "quadratic"] satisfies FitTerms[];

export interface CursorCalibration {
  version: typeof CURSOR_CALIBRATION_VERSION;
  /** The head features the fit was made with; a different FIT_TERMS means calibrating again. */
  terms: FitTerms;
  fit: HeadFit;
  /** Every display's physical rectangle when the fit was made, in layout order. */
  displays: Rect[];
}

export function cursorCalibrationFile(appData: string): string {
  return path.join(appData, "gaze-cursor-calibration.json");
}

function dotsOn(r: Rect, fractions: readonly (readonly [number, number])[]): Point[] {
  return fractions.map(([fx, fy]) => roundPoint({ x: r.x + fx * r.w, y: r.y + fy * r.h }));
}

/** The primary display's dots first (HEAD_CAL, as icon mode), then SECONDARY_CAL on each other display, left to right. Physical px. */
export function calibrationDots(layout: Layout): Point[] {
  const primary = primaryOf(layout);
  return [...dotsOn(primary.phys, HEAD_CAL), ...layout.filter((d) => d !== primary).flatMap((d) => dotsOn(d.phys, SECONDARY_CAL))];
}

/** A saved calibration fits when it was made on these same displays with the current FIT_TERMS. */
export function fitsLayout(cal: CursorCalibration, layout: Layout): boolean {
  return cal.terms === FIT_TERMS && sameRects(cal.displays, layout.map((d) => d.phys));
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function isRect(v: unknown): v is Rect {
  if (typeof v !== "object" || v === null) return false;
  const r = v as Record<string, unknown>;
  return finite(r.x) && finite(r.y) && finite(r.w) && finite(r.h) && r.w > 0 && r.h > 0;
}

/** Validates a decoded gaze-cursor-calibration.json. Wrong version, terms, feature count or shapes → null. */
export function parseCursorCalibration(raw: unknown): CursorCalibration | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (r.version !== CURSOR_CALIBRATION_VERSION) return null;
  if (typeof r.terms !== "string" || !TERMS.includes(r.terms)) return null;
  const terms = r.terms as FitTerms;
  if (!isValidFit(r.fit) || r.fit.mean.length !== FEATURE_COUNT[terms]) return null;
  if (!Array.isArray(r.displays) || r.displays.length === 0 || r.displays.length > MAX_DISPLAYS || !r.displays.every(isRect)) return null;
  // Rebuilt field by field: only these numbers are kept (and saved again), never extra keys.
  const { mean, std, wx, wy } = r.fit;
  return {
    version: CURSOR_CALIBRATION_VERSION,
    terms,
    fit: { mean: [...mean], std: [...std], wx: [...wx], wy: [...wy] },
    displays: (r.displays as Rect[]).map(({ x, y, w, h }) => ({ x, y, w, h })),
  };
}

/** Written aside, then renamed: a crash mid-write cannot leave a half file (as calibration.ts). */
export function saveCursorCalibration(file: string, cal: CursorCalibration): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, JSON.stringify(cal, null, 2));
  renameSync(`${file}.tmp`, file);
}

/** Missing → null, silently (first use). Corrupt or invalid → null, logged as `gaze_calibration_invalid` with a reason. */
export function loadCursorCalibration(file: string, log: Logger): CursorCalibration | null {
  if (!existsSync(file)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    log.warn("gaze_calibration_invalid", { kind: "cursor", reason: "invalid_json" });
    return null;
  }
  const parsed = parseCursorCalibration(raw);
  if (!parsed) log.warn("gaze_calibration_invalid", { kind: "cursor", reason: "invalid_shape" });
  return parsed;
}
