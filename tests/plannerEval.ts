// Shared by the planner tests: loads eval/voice-plans.json and decides whether a plan is an acceptable answer.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Step } from "../src/core/control/steps";
import { normalise } from "../src/core/control/text";

/** A wanted step. `what` may list alternatives and matches loosely (either text contains the other); `text` matches
 * after normalising; every other field must be equal, and a field missing here must be missing in the answer. */
export type WantStep = Record<string, unknown> & { op: string };

export interface PlanCase {
  say: string;
  ctx: { screens: number; head: boolean };
  /** "none": the request cannot be done with the steps, so no steps is the right answer. Else any one list is right. */
  want: "none" | WantStep[][];
  /** "holdout": written after the prompt was first tuned and never tuned against; report it separately. */
  split?: "holdout";
}

export function loadPlanCases(): PlanCase[] {
  const file = join(__dirname, "..", "eval", "voice-plans.json");
  return JSON.parse(readFileSync(file, "utf8")) as PlanCase[];
}

function wordsMatch(want: string, got: string): boolean {
  const a = normalise(want);
  const b = normalise(got);
  return a === b || (a !== "" && b.includes(a)) || (b !== "" && a.includes(b));
}

export function stepMatches(want: WantStep, got: Step): boolean {
  const gotRecord = got as unknown as Record<string, unknown>;
  const keys = new Set([...Object.keys(want), ...Object.keys(gotRecord)]);
  for (const key of keys) {
    const w = want[key];
    const g = gotRecord[key];
    if (key === "what") {
      const options = Array.isArray(w) ? (w as string[]) : typeof w === "string" ? [w] : [];
      if (typeof g !== "string" || !options.some((o) => wordsMatch(o, g))) return false;
    } else if (key === "text") {
      if (typeof w !== "string" || typeof g !== "string" || normalise(w) !== normalise(g)) return false;
    } else if (w !== g) {
      return false;
    }
  }
  return true;
}

export function planMatches(want: PlanCase["want"], got: Step[] | null): boolean {
  if (want === "none") return got === null || got.length === 0;
  if (got === null) return false;
  return want.some((list) => list.length === got.length && list.every((w, i) => stepMatches(w, got[i]!)));
}
