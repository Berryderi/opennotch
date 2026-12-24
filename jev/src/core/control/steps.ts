// The fixed menu of things voice control can do (guardrail 1), and the strict validator for step lists that come from
// anywhere we do not control (the AI planner's JSON). Pure: no node, electron or DOM imports.

import { isFullPath } from "./files";

export type MouseButton = "left" | "right" | "double";
export type WindowAction = "close" | "minimize" | "maximize" | "restore" | "move" | "snapLeft" | "snapRight";
export type ScrollAmount = "little" | "normal" | "lot" | "top" | "bottom";

/** Every key or shortcut a step may press (guardrail 5). Nothing with the Windows key except snap left/right. */
export const KEY_CHORDS = [
  "enter", "tab", "escape", "backspace", "delete", "space",
  "up", "down", "left", "right", "home", "end", "pageup", "pagedown",
  "f5", "f11",
  "ctrl+a", "ctrl+c", "ctrl+v", "ctrl+x", "ctrl+z", "ctrl+y", "ctrl+s", "ctrl+f", "ctrl+t", "ctrl+w",
  "ctrl+l", "ctrl+r", "ctrl+n", "ctrl+p",
  "ctrl+shift+t", "ctrl+tab", "ctrl+shift+tab", "ctrl+home", "ctrl+end", "ctrl+plus", "ctrl+minus",
  "alt+left", "alt+right", "alt+tab", "shift+tab",
  "win+left", "win+right",
] as const;

export type KeyChord = (typeof KEY_CHORDS)[number];

export type Step =
  | { op: "open"; what: string; screen?: number } // screen: 1-based user number
  | { op: "focus"; what: string }
  | { op: "focusScreen"; screen: number }
  | { op: "click"; what: string; button: MouseButton }
  | { op: "clickHere"; button: MouseButton }
  | { op: "clickNumber"; n: number; button: MouseButton }
  | { op: "showNumbers"; screen?: number }
  | { op: "hideNumbers" }
  | { op: "type"; text: string }
  | { op: "press"; keys: KeyChord }
  | { op: "scroll"; direction: "up" | "down"; amount: ScrollAmount }
  | { op: "window"; action: WindowAction; screen?: number }
  | { op: "help" };

export type Meta = "cancel" | "confirm" | "off";
export type Parsed = { kind: "steps"; steps: Step[] } | { kind: "meta"; meta: Meta };

/** A plan longer than this is dropped whole, so a confused model cannot queue a long run of actions. */
export const MAX_STEPS = 10;
/** Longest text a type step may carry; the helper enforces the same limit independently. */
export const MAX_TYPE_CHARS = 500;
/** Longest app, window or element name in a step (what the user asked for, not what is on screen). */
export const MAX_WHAT_CHARS = 120;
/** A full path given to "open" (find_files' results) may be as long as a Windows path. */
export const MAX_PATH_CHARS = 260;
/** Screens are numbered 1..9 by the user. */
export const MAX_SCREEN = 9;
/** Largest number badge a "click <n>" step may name. */
export const MAX_NUMBER = 999;

const KEY_CHORD_SET: ReadonlySet<string> = new Set(KEY_CHORDS);

export function isKeyChord(value: unknown): value is KeyChord {
  return typeof value === "string" && KEY_CHORD_SET.has(value);
}

const BUTTONS: readonly string[] = ["left", "right", "double"];
const SCROLL_AMOUNTS: readonly string[] = ["little", "normal", "lot", "top", "bottom"];
const WINDOW_ACTIONS: readonly string[] = ["close", "minimize", "maximize", "restore", "move", "snapLeft", "snapRight"];

/** Control characters (a newline in typed text would press Enter, which only `press` may do). */
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The keys of `obj` that hold a value (a key present with `undefined` counts as absent, as JSON cannot carry it). */
function presentKeys(obj: Record<string, unknown>): string[] {
  return Object.keys(obj).filter((k) => obj[k] !== undefined);
}

/** True when the step has exactly the `required` keys plus any subset of the `optional` ones, and nothing else. */
function hasOnly(obj: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []): boolean {
  const keys = presentKeys(obj);
  if (!required.every((k) => keys.includes(k))) return false;
  return keys.every((k) => k === "op" || required.includes(k) || optional.includes(k));
}

function cleanString(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > max || CONTROL_CHARS.test(trimmed)) return null;
  return trimmed;
}

function intInRange(value: unknown, min: number, max: number): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : null;
}

/** `undefined` when the field is absent, a number when valid, `null` when present but wrong. */
function optionalScreen(obj: Record<string, unknown>): number | null | undefined {
  if (obj.screen === undefined) return undefined;
  return intInRange(obj.screen, 1, MAX_SCREEN);
}

function parseStep(raw: unknown): Step | null {
  if (!isRecord(raw)) return null;
  switch (raw.op) {
    case "open": {
      if (!hasOnly(raw, ["what"], ["screen"])) return null;
      const what = cleanString(raw.what, typeof raw.what === "string" && isFullPath(raw.what.trim()) ? MAX_PATH_CHARS : MAX_WHAT_CHARS);
      const screen = optionalScreen(raw);
      if (what === null || screen === null) return null;
      return screen === undefined ? { op: "open", what } : { op: "open", what, screen };
    }
    case "focus": {
      if (!hasOnly(raw, ["what"])) return null;
      const what = cleanString(raw.what, MAX_WHAT_CHARS);
      return what === null ? null : { op: "focus", what };
    }
    case "focusScreen": {
      if (!hasOnly(raw, ["screen"])) return null;
      const screen = intInRange(raw.screen, 1, MAX_SCREEN);
      return screen === null ? null : { op: "focusScreen", screen };
    }
    case "click": {
      if (!hasOnly(raw, ["what", "button"])) return null;
      const what = cleanString(raw.what, MAX_WHAT_CHARS);
      if (what === null || typeof raw.button !== "string" || !BUTTONS.includes(raw.button)) return null;
      return { op: "click", what, button: raw.button as MouseButton };
    }
    case "clickHere": {
      if (!hasOnly(raw, ["button"])) return null;
      if (typeof raw.button !== "string" || !BUTTONS.includes(raw.button)) return null;
      return { op: "clickHere", button: raw.button as MouseButton };
    }
    case "clickNumber": {
      if (!hasOnly(raw, ["n", "button"])) return null;
      const n = intInRange(raw.n, 1, MAX_NUMBER);
      if (n === null || typeof raw.button !== "string" || !BUTTONS.includes(raw.button)) return null;
      return { op: "clickNumber", n, button: raw.button as MouseButton };
    }
    case "showNumbers": {
      if (!hasOnly(raw, [], ["screen"])) return null;
      const screen = optionalScreen(raw);
      if (screen === null) return null;
      return screen === undefined ? { op: "showNumbers" } : { op: "showNumbers", screen };
    }
    case "hideNumbers":
      return hasOnly(raw, []) ? { op: "hideNumbers" } : null;
    case "type": {
      if (!hasOnly(raw, ["text"])) return null;
      const text = cleanString(raw.text, MAX_TYPE_CHARS);
      return text === null ? null : { op: "type", text };
    }
    case "press": {
      if (!hasOnly(raw, ["keys"])) return null;
      return isKeyChord(raw.keys) ? { op: "press", keys: raw.keys } : null;
    }
    case "scroll": {
      if (!hasOnly(raw, ["direction", "amount"])) return null;
      if (raw.direction !== "up" && raw.direction !== "down") return null;
      if (typeof raw.amount !== "string" || !SCROLL_AMOUNTS.includes(raw.amount)) return null;
      return { op: "scroll", direction: raw.direction, amount: raw.amount as ScrollAmount };
    }
    case "window": {
      if (!hasOnly(raw, ["action"], ["screen"])) return null;
      if (typeof raw.action !== "string" || !WINDOW_ACTIONS.includes(raw.action)) return null;
      const screen = optionalScreen(raw);
      if (screen === null) return null;
      const action = raw.action as WindowAction;
      return screen === undefined ? { op: "window", action } : { op: "window", action, screen };
    }
    case "help":
      return hasOnly(raw, []) ? { op: "help" } : null;
    default:
      return null;
  }
}

/**
 * Strict validator for a step list from untrusted JSON. Returns fresh, trimmed step objects, or null if anything is
 * wrong: not an array, more than MAX_STEPS, an unknown op, a missing, extra or mistyped field, a bad key chord.
 * An empty array is valid (the planner's "nothing to do"); callers decide what an empty plan means.
 */
export function parseSteps(raw: unknown): Step[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_STEPS) return null;
  const steps: Step[] = [];
  for (const item of raw) {
    const step = parseStep(item);
    if (step === null) return null;
    steps.push(step);
  }
  return steps;
}

/** How much of a long name or text the pill shows. */
const DESCRIBE_MAX_CHARS = 40;

function shorten(text: string): string {
  return text.length <= DESCRIBE_MAX_CHARS ? text : `${text.slice(0, DESCRIBE_MAX_CHARS - 1)}…`;
}

function onScreen(screen: number | undefined): string {
  return screen === undefined ? "" : ` on screen ${screen}`;
}

function clickVerb(button: MouseButton): string {
  return button === "double" ? "Double click" : button === "right" ? "Right click" : "Click";
}

const SCROLL_WORDS: Record<ScrollAmount, string> = {
  little: " a little",
  normal: "",
  lot: " a lot",
  top: " to the top",
  bottom: " to the bottom",
};

/** A short plain line for the pill, e.g. "Open chrome on screen 2". */
export function describeStep(step: Step): string {
  switch (step.op) {
    case "open":
      return `Open ${shorten(step.what)}${onScreen(step.screen)}`;
    case "focus":
      return `Switch to ${shorten(step.what)}`;
    case "focusScreen":
      return `Go to screen ${step.screen}`;
    case "click":
      return `${clickVerb(step.button)} ${shorten(step.what)}`;
    case "clickHere":
      return `${clickVerb(step.button)} here`;
    case "clickNumber":
      return `${clickVerb(step.button)} ${step.n}`;
    case "showNumbers":
      return `Show numbers${onScreen(step.screen)}`;
    case "hideNumbers":
      return "Hide numbers";
    case "type":
      return `Type "${shorten(step.text)}"`;
    case "press":
      return `Press ${step.keys}`;
    case "scroll":
      if (step.amount === "top" || step.amount === "bottom") return `Scroll${SCROLL_WORDS[step.amount]}`;
      return `Scroll ${step.direction}${SCROLL_WORDS[step.amount]}`;
    case "window":
      switch (step.action) {
        case "close":
          return "Close window";
        case "minimize":
          return "Minimize window";
        case "maximize":
          return "Maximize window";
        case "restore":
          return "Restore window";
        case "move":
          return step.screen === undefined ? "Move window" : `Move window to screen ${step.screen}`;
        case "snapLeft":
          return "Snap window left";
        case "snapRight":
          return "Snap window right";
      }
      return "Window";
    case "help":
      return "Show help";
  }
}
