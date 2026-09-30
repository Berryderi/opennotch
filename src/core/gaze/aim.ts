// The aim test (`--gaze-aim-test`): the probe's 9-target check that head pointing is good enough,
// run through the feature's own calibration, re-centre and pointer. The page runs the targets; main
// validates what it reports and saves it. Browser-safe: no node or electron imports.
import type { DesktopIcon } from "./icons";

/** Targets per run (the probe's VALIDATION_TARGETS). */
export const AIM_TARGETS = 9;
/** A target with no Space press for this long counts as timed out (the probe's value). */
export const AIM_TIMEOUT_MS = 8000;
/** Pause between targets (the probe's value). */
export const AIM_PAUSE_MS = 250;

const FILE_PREFIX = "gaze-aim-";

/** One target. `target` indexes the icons main sent: logs stay generic, so never a name or path. */
export interface AimTargetResult {
  target: number;
  hit: boolean;
  /** From the target showing to the Space press; null when it timed out. */
  ms: number | null;
  timedOut: boolean;
}

export interface AimSummary {
  /** "hits/targets", as the probe wrote it. */
  hits: string;
  medianHitMs: number | null;
  wrongIcon: number;
  timedOut: number;
  /** Times the test window lost the keyboard during the run: presses in that time went elsewhere. */
  focusLost: number;
}

export interface AimResultPayload {
  summary: AimSummary;
  results: AimTargetResult[];
}

/** Up to `count` icons spread over the grid (sorted by x, then y), so a run covers near and far corners. Indexes into `icons`. */
export function pickTargets(icons: DesktopIcon[], count: number): number[] {
  const sorted = icons.map((icon, i) => ({ icon, i })).sort((a, b) => a.icon.x - b.icon.x || a.icon.y - b.icon.y);
  const n = Math.min(count, sorted.length);
  return Array.from({ length: n }, (_, k) => sorted[Math.round((k * (sorted.length - 1)) / Math.max(1, n - 1))]!.i);
}

/**
 * One target's outcome. `highlighted` is the index of the icon under the pointer when Space was
 * pressed (-1 for none); `pressedAfterMs` is null when no Space came in time. Chromium runs queued
 * input before a timer that is already due, so a press can land a few ms after the deadline yet
 * before the time-out fires: it counts, at the limit (main refuses anything over it).
 */
export function aimTargetResult(target: number, highlighted: number, pressedAfterMs: number | null): AimTargetResult {
  if (pressedAfterMs === null) return { target, hit: false, ms: null, timedOut: true };
  return { target, hit: highlighted === target, ms: Math.min(Math.round(pressedAfterMs), AIM_TIMEOUT_MS), timedOut: false };
}

/** The probe's summary: the median is hitTimes[floor(n/2)] over hits only (the upper middle for an even count). */
export function summarise(results: AimTargetResult[], focusLost: number): AimSummary {
  const hitTimes = results
    .filter((r) => r.hit)
    .map((r) => r.ms as number)
    .sort((a, b) => a - b);
  return {
    hits: `${hitTimes.length}/${results.length}`,
    medianHitMs: hitTimes[Math.floor(hitTimes.length / 2)] ?? null,
    wrongIcon: results.filter((r) => !r.hit && !r.timedOut).length,
    timedOut: results.filter((r) => r.timedOut).length,
    focusLost,
  };
}

/** `gaze-aim-<ISO time>.json`, with ":" and "." replaced (neither belongs in a Windows file name). */
export function aimResultFileName(when: Date): string {
  return `${FILE_PREFIX}${when.toISOString().replace(/[:.]/g, "-")}.json`;
}

// ---------- validation (main: the page is untrusted) ----------

function exactly(raw: unknown, keys: readonly string[]): Record<string, unknown> | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const own = Object.keys(r);
  return own.length === keys.length && keys.every((k) => own.includes(k)) ? r : null;
}

const RESULT_KEYS = ["target", "hit", "ms", "timedOut"] as const;
const SUMMARY_KEYS = ["hits", "medianHitMs", "wrongIcon", "timedOut", "focusLost"] as const;
const PAYLOAD_KEYS = ["summary", "results"] as const;

const count = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

function parseTargetResult(raw: unknown, target: number): AimTargetResult | null {
  const r = exactly(raw, RESULT_KEYS);
  if (!r || r.target !== target || typeof r.hit !== "boolean" || typeof r.timedOut !== "boolean") return null;
  if (r.timedOut) return r.hit === false && r.ms === null ? { target, hit: false, ms: null, timedOut: true } : null;
  if (!count(r.ms) || r.ms > AIM_TIMEOUT_MS) return null;
  return { target, hit: r.hit, ms: r.ms, timedOut: false };
}

/**
 * Why main refused a result, for the log: a fixed word and, for an entry, its position. Never the
 * page's own text, which could carry an icon's name or path.
 */
export type AimRejection = { reason: "shape" | "count" | "summary" } | { reason: "entry"; index: number };
export type AimCheck = { ok: true; result: AimResultPayload } | ({ ok: false } & AimRejection);

/**
 * `gaze:aim-result`: one entry per target main would pick from the icons it sent, in that order,
 * with no field beyond the ones saved (so no name or path can reach the logs folder), and a summary
 * that follows from the entries.
 */
export function checkAimResult(raw: unknown, targets: readonly number[]): AimCheck {
  const r = exactly(raw, PAYLOAD_KEYS);
  if (!r || !Array.isArray(r.results)) return { ok: false, reason: "shape" };
  if (targets.length === 0 || r.results.length !== targets.length) return { ok: false, reason: "count" };
  const results: AimTargetResult[] = [];
  for (const [index, entry] of r.results.entries()) {
    const parsed = parseTargetResult(entry, targets[index]!);
    if (!parsed) return { ok: false, reason: "entry", index };
    results.push(parsed);
  }
  const s = exactly(r.summary, SUMMARY_KEYS);
  if (!s || !count(s.focusLost)) return { ok: false, reason: "summary" };
  const summary = summarise(results, s.focusLost);
  if (!SUMMARY_KEYS.every((k) => s[k] === summary[k])) return { ok: false, reason: "summary" };
  return { ok: true, result: { summary, results } };
}

export function parseAimResult(raw: unknown, targets: readonly number[]): AimResultPayload | null {
  const check = checkAimResult(raw, targets);
  return check.ok ? check.result : null;
}

// ---------- keys (page) ----------

/** waiting: for the Space that starts the test; running: a target is showing; busy: dots, pauses; done: the summary is up. */
export type AimPhase = "waiting" | "running" | "busy" | "done";
export type AimKeyAction = "start" | "space" | "again" | "recalibrate" | "end";

/**
 * What a key does in the aim test. A held Space repeats, and must never answer the next target
 * (the pause between targets is shorter than the keyboard's repeat delay).
 */
export function aimKeyAction(key: string, repeat: boolean, phase: AimPhase): AimKeyAction | null {
  if (key === "Escape") return "end";
  if (repeat) return null;
  if (key === " ") return phase === "waiting" ? "start" : phase === "running" ? "space" : null;
  if (phase !== "done") return null;
  if (key === "r" || key === "R") return "again";
  if (key === "c" || key === "C") return "recalibrate";
  return null;
}

/**
 * Whether keys are reaching the page, as far as the page can tell. Only a key press proves it:
 * Windows can keep another app in front while the window reports focus. A blur takes the proof away.
 */
export class AimFocus {
  private proven = false;
  private running = false;
  private lost = 0;

  get keyboardProven(): boolean {
    return this.proven;
  }

  key(): void {
    this.proven = true;
  }

  blur(): void {
    this.proven = false;
    if (this.running) this.lost++;
  }

  /** A run that starts without proof counts as one loss, so its saved numbers show it. */
  startRun(): void {
    this.running = true;
    this.lost = this.proven ? 0 : 1;
  }

  /** The run's `focusLost`. */
  endRun(): number {
    this.running = false;
    return this.lost;
  }
}
