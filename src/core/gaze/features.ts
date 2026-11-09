// The head features the fit maps to the screen. Browser-safe: the page computes them every frame, and main
// checks that a saved fit has the right number of them.
import type { FitTerms } from "./cursorTuning";

/** How many features each kind of fit uses. */
export const FEATURE_COUNT: Record<FitTerms, number> = { linear: 2, quadratic: 5 };

/** [m8, m9] (the face's sideways and vertical direction), or those plus m8², m9² and m8·m9 for wide head turns. */
export function cursorFeatures(head: readonly [number, number], terms: FitTerms): number[] {
  const [a, b] = head;
  return terms === "linear" ? [a, b] : [a, b, a * a, b * b, a * b];
}
