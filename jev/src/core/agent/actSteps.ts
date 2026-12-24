// The PC agent's undoable tools that act on windows (open, focus, click, type, keys, scroll, window moves), the pure
// part: a checked call becomes one of the executor's own steps (src/core/control/steps.ts), so every guard that
// exists for spoken commands applies to the agent unchanged: risky clicks ask, typed text and keys are checked, no
// admin windows, no password boxes, clicks bound to the scanned window. Refusals come back in fixed words built from
// the executor's refusal codes, never from screen text. The glue is src/control/agentActTools.ts.
import { centre } from "../screen/displays";
import type { WindowInfo } from "../control/helper";
import { fileLabel, isFullPath } from "../control/files";
import { REFUSALS, isRefusalCode, type RefusalCode } from "../control/safety";
import type { ScreenInfo } from "../control/screens";
import { KEY_CHORDS, MAX_SCREEN, MAX_TYPE_CHARS, MAX_WHAT_CHARS, parseSteps, type Step } from "../control/steps";
import { chatPlace } from "./sends";

/** The tools that run as one executor step. */
export const ACT_STEP_TOOLS = ["open", "focus_window", "click", "type_text", "press_keys", "scroll", "window_action"] as const;
export type ActStepTool = (typeof ACT_STEP_TOOLS)[number];

/**
 * The keys the agent may press: the planner's list for model-made steps (planner.ts PLANNER_KEYS), so no Windows-key
 * chord and no alt+tab. The owner's own spoken keys still use the full KEY_CHORDS.
 */
export const AGENT_KEYS: readonly string[] = KEY_CHORDS.filter((k) => !k.startsWith("win+") && k !== "alt+tab");

/** The model's own text is echoed back cut to this. */
const MAX_ECHO = 40;
const echo = (s: string): string => oneLine(s).slice(0, MAX_ECHO);

function oneLine(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim();
}

/** Words of an app's name that do not tell one app from another. */
const APP_COMMON = new Set(["microsoft", "windows", "google", "app", "the"]);
const appWords = (s: string): string[] => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 2);

/** Whether the owner named the app: a telling word of its name is among their words ("vs code": Visual Studio Code). */
export function appNamed(app: string, said: string): boolean {
  const heard = new Set(appWords(said));
  return appWords(app).some((w) => !APP_COMMON.has(w) && heard.has(w));
}

export const APP_NOT_NAMED = "The owner did not name that app: use open, which opens the file with its usual program.";

type StepResult = { ok: true; step: Step } | { ok: false; reason: string };

/** Why the executor's validator turned a step down, per tool. */
const STEP_RULES: Record<ActStepTool, string> = {
  open: `open: "what" must be a name of 1 to ${MAX_WHAT_CHARS} characters on one line, and "screen" a number from 1 to ${MAX_SCREEN}.`,
  focus_window: `focus_window: "window" must be 1 to ${MAX_WHAT_CHARS} characters on one line.`,
  click: `click: "target" must be a name of 1 to ${MAX_WHAT_CHARS} characters on one line.`,
  type_text: `type_text: the text must be 1 to ${MAX_TYPE_CHARS} characters on one line (use press_keys for enter or tab).`,
  press_keys: "press_keys: not an allowed key.",
  scroll: "scroll: direction is up or down.",
  window_action: `window_action: "screen" must be a number from 1 to ${MAX_SCREEN}.`,
};

/**
 * The executor step for a call whose arguments already passed checkArgs. The step is then run through the
 * executor's own validator (parseSteps), so its limits (lengths, one line, the key allowlist) hold here too.
 */
export function actStep(name: ActStepTool, args: Record<string, unknown>): StepResult {
  let raw: Record<string, unknown>;
  switch (name) {
    case "open":
      raw = { op: "open", what: args.what, screen: args.screen };
      break;
    case "focus_window":
      raw = { op: "focus", what: args.window };
      break;
    case "click":
      raw = { op: "click", what: args.target, button: args.button ?? "left" };
      break;
    case "type_text":
      raw = { op: "type", text: args.text };
      break;
    case "press_keys": {
      const keys = typeof args.keys === "string" ? args.keys.toLowerCase().replace(/\s+/g, "") : args.keys;
      raw = { op: "press", keys };
      if (typeof keys !== "string" || !(AGENT_KEYS as readonly string[]).includes(keys)) {
        return { ok: false, reason: `press_keys: "${echo(String(args.keys))}" is not an allowed key. Allowed: ${AGENT_KEYS.join(", ")}.` };
      }
      break;
    }
    case "scroll":
      raw = { op: "scroll", direction: args.direction, amount: args.amount ?? "normal" };
      break;
    case "window_action":
      // Closing waits for "confirm": it is close_window, a permanent tool, never an undoable window action.
      if (args.action === "close") return { ok: false, reason: "window_action can't close a window: use close_window." };
      raw = { op: "window", action: args.action, screen: args.screen };
      break;
  }
  const steps = parseSteps([raw]);
  const step = steps?.[0];
  return step ? { ok: true, step } : { ok: false, reason: STEP_RULES[name] };
}

/** What to try next after a refusal, where something useful exists. */
const HINTS: Partial<Record<RefusalCode, string>> = {
  not_found: "read_screen shows what can be clicked.",
  none_open: "find_apps shows what the launcher can open.",
  unsure_open: "find_apps shows the exact names.",
  no_window: "list_windows shows what is open.",
  gone: "list_windows shows what is open.",
  cancelled: "The owner stopped it: do not try again.",
  mouse: "The owner moved the mouse: do not try again.",
  timeout: "Nobody said confirm: do not try again.",
};

/** The model's words for an executor refusal code: the pill's own sentence, and a hint. */
export function refusalForModel(code: string): string {
  if (!isRefusalCode(code)) return "Something went wrong, so I stopped.";
  const hint = HINTS[code];
  return `${REFUSALS[code]}.${hint ? ` ${hint}` : ""}`;
}

// ---------- what happened ----------

const label = (w: WindowInfo): string => `${oneLine(w.process) || "unknown app"} "${oneLine(w.title)}"`;

function screenOf(w: WindowInfo, screens: readonly ScreenInfo[]): number | null {
  const c = centre(w.rect);
  const s = screens.find((sc) => c.x >= sc.bounds.x && c.x < sc.bounds.x + sc.bounds.w && c.y >= sc.bounds.y && c.y < sc.bounds.y + sc.bounds.h);
  return s?.number ?? null;
}

function frontLine(after: readonly WindowInfo[] | null): string {
  const front = after?.find((w) => w.foreground);
  return front ? ` In front now: ${label(front)}.` : "";
}

const SCROLLED: Record<string, string> = { little: " a little", normal: "", lot: " a lot" };
const CLICKED: Record<string, string> = { left: "Clicked", right: "Right-clicked", double: "Double-clicked" };
/** After typing into a chat or mail window (eval 2026-11-29, t-discord-hi: "hi" typed, then "Sent" with no Enter). */
export const NOT_SENT_YET = "Not sent yet: press enter to send it (the owner is asked to confirm first).";
const WINDOW_DONE: Record<string, string> = { minimize: "Minimized", maximize: "Maximized", restore: "Restored", snapLeft: "Snapped left", snapRight: "Snapped right", move: "Moved" };

/**
 * The model's result text after a step ran: what was done, then what the windows look like now (read after the
 * step), so the model hears what really happened rather than what it asked for. `before` and `after` are the window
 * lists from just before and just after the step; null when they could not be read.
 */
export function actDoneText(step: Step, before: readonly WindowInfo[] | null, after: readonly WindowInfo[] | null, screens: readonly ScreenInfo[]): string {
  const target = before?.find((w) => w.foreground);
  switch (step.op) {
    case "open":
      return `Opened "${echo(isFullPath(step.what) ? fileLabel(step.what) : step.what)}"${step.screen === undefined ? "" : ` on screen ${step.screen}`}.${frontLine(after)}`;
    case "focus":
      return `Switched to "${echo(step.what)}".${frontLine(after)}`;
    case "click":
      return `${CLICKED[step.button]} "${echo(step.what)}".${frontLine(after)}`;
    case "type": {
      const chat = target !== undefined && chatPlace({ process: target.process, title: target.title }) !== null;
      return `Typed ${step.text.length} characters${target ? ` into ${label(target)}` : ""}.${chat ? ` ${NOT_SENT_YET}` : ""}`;
    }
    case "press":
      return `Pressed ${step.keys}.${frontLine(after)}`;
    case "scroll":
      return step.amount === "top" || step.amount === "bottom" ? `Scrolled to the ${step.amount}.` : `Scrolled ${step.direction}${SCROLLED[step.amount]}.`;
    case "window": {
      const done = WINDOW_DONE[step.action] ?? "Changed";
      if (!target) return `${done} the front window.`;
      if (!after) return `${done} ${label(target)}.`;
      const now = after.find((w) => w.hwnd === target.hwnd);
      if (!now) return `${done} ${label(target)}. That window is no longer listed.`;
      const state = now.minimized ? "minimized" : now.maximized ? "maximized" : "a normal window";
      const n = now.minimized ? null : screenOf(now, screens);
      return `${done} ${label(target)}. It is now ${state}${n === null ? "" : ` on screen ${n}`}.`;
    }
    default:
      return "Done.";
  }
}
