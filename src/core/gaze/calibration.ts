import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Logger } from "../log";
import { CALIBRATION_VERSION } from "./calibrationVersion";
import type { HeadFit } from "./pointer";

export interface Calibration {
  version: number;
  fit: HeadFit;
  /** Window px the fit was made on; a mismatch with the current screen is the caller's decision. */
  screen: { width: number; height: number };
}

export function calibrationFile(appData: string): string {
  return path.join(appData, "gaze-calibration.json");
}

/** Head pointing uses 2 features; a little room for more, but the page (untrusted) can't send huge arrays. */
const MAX_FEATURES = 8;

function isFiniteNumberArray(v: unknown): v is number[] {
  return Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === "number" && Number.isFinite(x));
}

export function isValidFit(fit: unknown): fit is HeadFit {
  if (typeof fit !== "object" || fit === null) return false;
  const f = fit as Record<string, unknown>;
  if (!isFiniteNumberArray(f.mean) || !isFiniteNumberArray(f.std) || !isFiniteNumberArray(f.wx) || !isFiniteNumberArray(f.wy)) {
    return false;
  }
  // wx/wy hold one weight per feature plus the intercept.
  const k = (f.mean as number[]).length;
  if (k > MAX_FEATURES) return false;
  return (f.std as number[]).length === k && (f.wx as number[]).length === k + 1 && (f.wy as number[]).length === k + 1;
}

function isValidScreen(screen: unknown): screen is Calibration["screen"] {
  if (typeof screen !== "object" || screen === null) return false;
  const s = screen as Record<string, unknown>;
  return typeof s.width === "number" && Number.isFinite(s.width) && typeof s.height === "number" && Number.isFinite(s.height);
}

/**
 * Validates a decoded gaze-calibration.json — or, later, the overlay's `gaze:calibrated` IPC
 * payload, which is why this takes `unknown` and has no fs dependency. Wrong version, wrong
 * shapes, or a non-finite number anywhere → null.
 */
export function parseCalibration(raw: unknown): Calibration | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (r.version !== CALIBRATION_VERSION) return null;
  if (!isValidFit(r.fit)) return null;
  if (!isValidScreen(r.screen)) return null;
  // Rebuilt field by field: only numbers are kept (and later saved), never extra keys the page added.
  const { mean, std, wx, wy } = r.fit;
  const { width, height } = r.screen;
  return { version: CALIBRATION_VERSION, fit: { mean: [...mean], std: [...std], wx: [...wx], wy: [...wy] }, screen: { width, height } };
}

/** Written aside, then renamed: a crash mid-write cannot leave a half file that loses the fit (matches localJudge.ts's VectorCache). */
export function saveCalibration(file: string, cal: Calibration): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, JSON.stringify(cal, null, 2));
  renameSync(`${file}.tmp`, file);
}

/**
 * Missing file → null, silently (first run, nothing to warn about). Corrupt JSON or a file that
 * fails `parseCalibration` (wrong version, wrong shapes, non-finite numbers) → null, logged as
 * `gaze_calibration_invalid` with a reason.
 */
export function loadCalibration(file: string, log: Logger): Calibration | null {
  if (!existsSync(file)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8").replace(/^﻿/, ""));
  } catch (err) {
    log.warn("gaze_calibration_invalid", { file, reason: "invalid_json", error: String(err) });
    return null;
  }
  const parsed = parseCalibration(raw);
  if (!parsed) {
    log.warn("gaze_calibration_invalid", { file, reason: "invalid_shape" });
    return null;
  }
  return parsed;
}
