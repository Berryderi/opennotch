// Screen numbering ("screen 1 is the main display") and reading "screen two" / "the left screen" out of a command.
// Pure: no node, electron or DOM imports.
import type { Rect } from "../screen/displays";
import { normalise, numberFromWords } from "./text";

export interface ScreenInfo {
  number: number;
  id: number;
  primary: boolean;
  bounds: Rect;
  work: Rect;
}

export interface DisplayInput {
  id: number;
  primary: boolean;
  bounds: Rect;
  work: Rect;
}

/** The main display is screen 1; the others follow left to right, then top to bottom. Physical px. */
export function numberScreens(displays: readonly DisplayInput[]): ScreenInfo[] {
  const primary = displays.find((d) => d.primary);
  const others = displays
    .filter((d) => d !== primary)
    .sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y);
  const ordered = primary ? [primary, ...others] : others;
  return ordered.map((d, i) => ({
    number: i + 1,
    id: d.id,
    primary: d.primary,
    bounds: d.bounds,
    work: d.work,
  }));
}

/** "other" is resolved by the caller against the screen it is currently on. */
export type ScreenRef = number | "other";
export interface ScreenRefMatch {
  screen: ScreenRef;
  /** The words left once the screen reference (and the "on"/"to" before it) is taken out, as given. */
  rest: string[];
}

const NOUNS: ReadonlySet<string> = new Set(["screen", "monitor", "display"]);
const LEADING_PREPOSITIONS: ReadonlySet<string> = new Set(["on", "in"]);
const TRAILING_PREPOSITIONS: ReadonlySet<string> = new Set(["on", "to", "onto", "in", "into", "at"]);
const DETERMINERS: ReadonlySet<string> = new Set(["the", "my"]);
const ORDINALS: Record<string, number> = {
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9,
};
const OTHER_QUALIFIERS: ReadonlySet<string> = new Set(["other", "another"]);
const MAIN_QUALIFIERS: ReadonlySet<string> = new Set(["main", "primary"]);

/** Screens as laid out, used only to resolve "left" and "right" exactly. */
export type Layout = readonly Pick<ScreenInfo, "number" | "bounds">[];

/**
 * The screen "the other screen" means when the user is on `current`: with two screens the one they are not on; with
 * more, the next one, back to 1 after the last. Null when there is no other screen or `current` is not a screen.
 */
export function otherScreen(current: number | undefined, count: number): number | null {
  if (current === undefined || !Number.isInteger(current) || count < 2 || current < 1 || current > count) return null;
  return (current % count) + 1;
}

function edgeScreen(layout: Layout, side: "left" | "right"): number {
  const sorted = [...layout].sort((a, b) => a.bounds.x - b.bounds.x);
  return (side === "left" ? sorted[0] : sorted[sorted.length - 1])!.number;
}

/**
 * Reads the reference starting at words[at]. Returns how many words it uses and what it means, or null.
 * Forms: "<screen|monitor|display> [number] <n>", "<left|right|main|primary|other|another|first..ninth> <noun>".
 */
function readRef(
  words: string[],
  at: number,
  count: number,
  layout: Layout | undefined,
): { screen: ScreenRef; length: number } | null {
  const first = words[at];
  const second = words[at + 1];
  if (first === undefined || second === undefined) return null;

  if (NOUNS.has(second)) {
    if (OTHER_QUALIFIERS.has(first)) return { screen: "other", length: 2 };
    if (MAIN_QUALIFIERS.has(first)) return { screen: 1, length: 2 };
    if (first === "left" || first === "right") {
      if (count <= 1) return { screen: 1, length: 2 };
      // Without the layout the best guess is that the main display is the left-most one.
      const screen = layout ? edgeScreen(layout, first) : first === "left" ? 1 : count;
      return { screen, length: 2 };
    }
    const ordinal = ORDINALS[first];
    if (ordinal !== undefined) return ordinal <= count ? { screen: ordinal, length: 2 } : null;
  }

  if (NOUNS.has(first)) {
    // "screen number two" / "screen two" / "screen 2"
    const hasNumberWord = second === "number" && words[at + 2] !== undefined;
    const numberAt = hasNumberWord ? at + 2 : at + 1;
    const value = numberFromWords(words[numberAt]!);
    if (value !== null && value >= 1 && value <= count) return { screen: value, length: numberAt - at + 1 };
  }
  return null;
}

/**
 * Finds a screen reference at the start ("screen one, open youtube", "on the left screen, ...") or at the end
 * ("... on screen two", "... to the other screen") of the words. `count` is how many screens there are; a number
 * above it is not a screen reference. `layout` (the numbered screens) lets "left" and "right" be exact; without it
 * "left" is screen 1 and "right" is the last screen.
 */
export function parseScreenRef(words: readonly string[], count: number, layout?: Layout): ScreenRefMatch | null {
  const list = [...words];
  const norm = list.map((w) => normalise(w));

  // Prefix: [on|in] [the|my] <ref> ...
  let at = 0;
  if (norm[at] !== undefined && LEADING_PREPOSITIONS.has(norm[at]!)) at += 1;
  if (norm[at] !== undefined && DETERMINERS.has(norm[at]!)) at += 1;
  const head = readRef(norm, at, count, layout);
  if (head) return { screen: head.screen, rest: list.slice(at + head.length) };

  // Suffix: ... [on|to|onto|in|into|at] [the|my] <ref>
  for (let start = norm.length - 2; start >= 0; start -= 1) {
    const ref = readRef(norm, start, count, layout);
    if (!ref || start + ref.length !== norm.length) continue;
    let cut = start;
    if (cut > 0 && DETERMINERS.has(norm[cut - 1]!)) cut -= 1;
    if (cut > 0 && TRAILING_PREPOSITIONS.has(norm[cut - 1]!)) cut -= 1;
    return { screen: ref.screen, rest: list.slice(0, cut) };
  }
  return null;
}
