// The AI planner: the user's own words -> a short list of steps from the fixed menu (guardrails 1, 2, 4, 5).
// The model sees only what was said and how many screens there are, never screen content. Whatever it answers is
// untrusted: every plan is re-checked in code before it is returned, and a plan with anything wrong is dropped whole.
// Pure: no node, electron or DOM imports; the model is injected as a `Brain`.
import type { Brain } from "./brain";
import { parseScreenRef, type Layout } from "./screens";
import { KEY_CHORDS, MAX_SCREEN, MAX_STEPS, parseSteps, type Step } from "./steps";
import { normalise, numberFromWords, typedPlaceholder, typedTextFromUtterance } from "./text";

/** Room for MAX_STEPS (10) steps with every field (the spike's longest six-step plan was 92 tokens); a cut-off reply is not parseable. */
const PLAN_MAX_TOKENS = 700;
/** Longer than any 15 s phrase the listener can deliver; refusing it keeps the prompt inside the model's context. */
const MAX_REQUEST_CHARS = 800;

/** The ops the model may emit. Number badges and help are the grammar's: the model never sees the screen. */
const PLANNER_OPS = ["open", "focus", "focusScreen", "click", "clickHere", "type", "press", "scroll", "window"] as const;

/** Guardrail 5: the Windows key is only for snapping, and that is the `window` step's job. */
const PLANNER_KEYS: readonly string[] = KEY_CHORDS.filter((k) => !k.startsWith("win+") && k !== "alt+tab");

const PLANNER_KEY_SET: ReadonlySet<string> = new Set(PLANNER_KEYS);

const NOUNS: ReadonlySet<string> = new Set(["screen", "monitor", "display"]);
/** Typing only a pronoun is the model misreading a command ("copy that" -> type "that"), never a request. */
const PRONOUNS: ReadonlySet<string> = new Set(["that", "it", "this", "them", "these", "those", "there", "here"]);
/** Words that make a delete or backspace press a thing the user actually asked for. */
const ERASE_WORDS: readonly string[] = ["delete", "backspace", "erase", "remove", "clear"];

/** `layout`: the numbered screens, so "left screen" is the one that is on the left, not screen 1. */
export type PlanContext = { screens: number; head: boolean; layout?: Layout };

export type PlanRejection =
  | "bad_reply" // not {"steps": [...]}
  | "empty" // the model decided there is nothing to do: a valid answer, not a failure
  | "too_long"
  | "bad_op" // an op the planner may not emit
  | "invalid" // parseSteps refused a step or the count
  | "screen" // a screen the user did not say, or one that does not exist
  | "typed_text" // typed words that were not spoken (guardrail 4)
  | "keys" // an erase or an Enter the user did not ask for, or select-all then erase
  | "order"; // text typed before the step that reaches the place the user named ("type hello in discord")

export type PlanCheck = { ok: true; steps: Step[] } | { ok: false; reason: PlanRejection };

// ---------- prompt and schema ----------

export function plannerSystemPrompt(ctx: PlanContext): string {
  const screens = Math.max(1, Math.min(MAX_SCREEN, Math.floor(ctx.screens)));
  const screenLine =
    screens === 1
      ? "The PC has 1 screen. Never use a screen number."
      : `The PC has ${screens} screens, numbered 1 to ${screens}.`;
  return `You turn one spoken request into steps that control a Windows PC. Reply with JSON {"steps": [...]} and nothing else.
Each step has "op" and only the fields that op needs:
- open: start an app, website, game or folder. "what" = its name as the user said it, with obvious speech-recogniser mistakes fixed ("no pad" is "notepad"). "screen" only if the user named a screen.
- focus: switch to a window that is already open. "what" = app name.
- focusScreen: make the window on one screen the active one. "screen".
- click: click a named thing on screen. "what" = the user's words for it. "button" = left, right or double.
- clickHere: click where the mouse pointer is. "button".
- type: type text. "text" = the user's own words, copied exactly. Never add or change words.
- press: press one key or shortcut. "keys" = one of: ${PLANNER_KEYS.join(", ")}.
- scroll: "direction" up or down; "amount" little, normal, lot, top or bottom.
- window: act on the active window. "action" = close, minimize, maximize, restore, snapLeft, snapRight or move; move needs "screen".
Rules:
- Use as few steps as possible, at most ${MAX_STEPS}.
- Leave "screen" out entirely unless the user said a screen ("screen two", "second screen"). Never pick one yourself.
- A request that is a question, asks for facts, news, weather, time, jokes or chat, or needs anything these steps cannot do: reply {"steps": []}. Never guess an app or a site for it.
- Keys, never typed words: "go back" is alt+left, "go forward" alt+right, "refresh" f5, "copy that" ctrl+c, "paste" ctrl+v, "undo" ctrl+z, "save" ctrl+s, "new tab" ctrl+t, "close the tab" ctrl+w (close window is the window step), "reopen the closed tab" ctrl+shift+t, "next tab" ctrl+tab, "zoom in" ctrl+plus, "zoom out" ctrl+minus, "address bar" ctrl+l.
- Never type the words of a command: "copy this and paste it into word" has no type step; it is ctrl+c, open word, ctrl+v.
- "find X on the page": press ctrl+f, type X, press enter.
- "open" and "opened" (a recogniser slip) always mean the open step, even when the app name is misspelled. To go to a website use open with the site name; "dot com" is written .com.
- "click it" or "click here" with no target is clickHere. Words after "click" that name something are a click step.
- "move this to screen two" is one window step with action move and screen 2. Do not add focusScreen to it.
- Only type words the user told you to type. Never press delete or backspace unless asked.
- Press enter only when the user says enter, return, send, search or find.
- "type X in Y": get to Y first (open it, or click it when it is a box or field), then type X.
- To search inside an app or site: open it, click its search box, type the words, press enter.
${screenLine}
Examples:
Request: open steam on the second screen
{"steps":[{"op":"open","what":"steam","screen":2}]}
Request: write thanks for the update and hit enter
{"steps":[{"op":"type","text":"thanks for the update"},{"op":"press","keys":"enter"}]}
Request: search amazon for headphones
{"steps":[{"op":"open","what":"amazon"},{"op":"click","what":"search box","button":"left"},{"op":"type","text":"headphones"},{"op":"press","keys":"enter"}]}
Request: type hello in discord
{"steps":[{"op":"open","what":"discord"},{"op":"type","text":"hello"}]}
Request: put this window on screen one
{"steps":[{"op":"window","action":"move","screen":1}]}
Request: opened photo shop on screen too
{"steps":[{"op":"open","what":"photoshop","screen":2}]}
Request: go to wikipedia dot org
{"steps":[{"op":"open","what":"wikipedia.org"}]}
Request: open the calculator
{"steps":[{"op":"open","what":"calculator"}]}
Request: what is the capital of france
{"steps":[]}
Request: tell me about black holes
{"steps":[]}`;
}

/** The shape the model is held to. Looser than `Step` on purpose: the code picks the fields each op needs. */
export function plannerSchema(ctx: PlanContext): object {
  const maxScreen = Math.max(1, Math.min(MAX_SCREEN, Math.floor(ctx.screens)));
  return {
    type: "object",
    properties: {
      steps: {
        type: "array",
        maxItems: MAX_STEPS,
        items: {
          type: "object",
          properties: {
            op: { type: "string", enum: [...PLANNER_OPS] },
            what: { type: "string" },
            screen: { type: "integer", minimum: 1, maximum: maxScreen },
            button: { type: "string", enum: ["left", "right", "double"] },
            text: { type: "string" },
            keys: { type: "string", enum: [...PLANNER_KEYS] },
            direction: { type: "string", enum: ["up", "down"] },
            amount: { type: "string", enum: ["little", "normal", "lot", "top", "bottom"] },
            action: { type: "string", enum: ["close", "minimize", "maximize", "restore", "move", "snapLeft", "snapRight"] },
          },
          required: ["op"],
        },
      },
    },
    required: ["steps"],
  };
}

// ---------- validation (code, not prompt) ----------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface ScreenMentions {
  /** Screens the user named by number (or "first".."ninth", "left", "right": exact with a layout, guessed without). */
  numbers: Set<number>;
  /** "screen five" when there are only two: the user named a screen that does not exist. */
  outOfRange: boolean;
}

/** Which screens the utterance names, found anywhere in it (not only at the start or end). */
function screenMentions(text: string, count: number, layout: Layout | undefined): ScreenMentions {
  const words = normalise(text).split(" ").filter((w) => w.length > 0);
  const numbers = new Set<number>();
  let outOfRange = false;
  for (let i = 0; i < words.length; i += 1) {
    const ref = parseScreenRef(words.slice(i), count, layout);
    if (ref && typeof ref.screen === "number") numbers.add(ref.screen);
    if (NOUNS.has(words[i]!)) {
      const next = words[i + 1] === "number" ? words[i + 2] : words[i + 1];
      const value = next === undefined ? null : numberFromWords(next);
      if (value !== null && value > count) outOfRange = true;
    }
  }
  return { numbers, outOfRange };
}

/** One model step -> the strict shape `parseSteps` checks, with only the fields its op uses. Null: not an allowed op. */
function toRawStep(item: unknown): Record<string, unknown> | null {
  if (!isRecord(item) || typeof item.op !== "string") return null;
  const op = item.op;
  const screen = item.screen === null ? undefined : item.screen;
  switch (op) {
    case "open":
      return { op, what: item.what, screen };
    case "focus":
      return { op, what: item.what };
    case "focusScreen":
      return { op, screen };
    case "click":
      return { op, what: item.what, button: item.button ?? "left" };
    case "clickHere":
      return { op, button: item.button ?? "left" };
    case "type":
      return { op, text: item.text };
    case "press":
      return { op, keys: item.keys };
    case "scroll":
      return { op, direction: item.direction, amount: item.amount ?? "normal" };
    case "window":
      return { op, action: item.action, screen };
    default:
      return null;
  }
}

/** The model likes to follow "move this to screen two" with "go to screen two"; the move already did that. */
function dropRedundantFocusScreen(steps: Step[]): Step[] {
  return steps.filter((step, i) => {
    const before = steps[i - 1];
    return !(step.op === "focusScreen" && before?.op === "window" && before.action === "move" && before.screen === step.screen);
  });
}

/** True when the plan's key presses are ones the user asked for. Also the PC agent's rule (src/core/agent/loop.ts). */
export function keysAreAsked(steps: readonly Step[], utterance: string): boolean {
  const heard = new Set(normalise(utterance).split(" "));
  let selectedAll = false;
  for (const step of steps) {
    if (step.op === "press" && step.keys === "ctrl+a") selectedAll = true;
    const erases = step.op === "press" && (step.keys === "delete" || step.keys === "backspace");
    if (!erases) continue;
    // Select-all then erase empties a document or a folder view: never from a guess, whatever was said.
    if (selectedAll) return false;
    if (!ERASE_WORDS.some((w) => heard.has(w))) return false;
  }
  return true;
}

/**
 * Checks a model answer against the user's words. Pure, so tests and the live eval can see why a plan was refused.
 * Steps: the answer must be {"steps": [...]}; each step is cut down to its op's own fields; screens the user did not
 * name are dropped (and a move that lost its screen takes the one screen the user did name); `parseSteps` has the
 * final word; typed text must be spoken; erasing keys must be asked for.
 */
export function validatePlan(raw: unknown, utterance: string, ctx: PlanContext): PlanCheck {
  if (!isRecord(raw) || !Array.isArray(raw.steps)) return { ok: false, reason: "bad_reply" };
  if (raw.steps.length === 0) return { ok: false, reason: "empty" };
  if (raw.steps.length > MAX_STEPS) return { ok: false, reason: "invalid" };

  const count = Math.max(1, Math.floor(ctx.screens));
  const mentions = screenMentions(utterance, count, ctx.layout);
  if (mentions.outOfRange) return { ok: false, reason: "screen" };

  const rawSteps: Record<string, unknown>[] = [];
  for (const item of raw.steps) {
    const step = toRawStep(item);
    if (step === null) return { ok: false, reason: "bad_op" };
    // Guardrail: a screen only counts when the user named it. The model invents "screen 1" otherwise.
    if (step.screen !== undefined && !(typeof step.screen === "number" && mentions.numbers.has(step.screen))) {
      delete step.screen;
    }
    // "move this to screen two" must keep its screen; one named screen is unambiguous, anything else is not a plan.
    if (step.op === "window" && step.action === "move" && step.screen === undefined && mentions.numbers.size === 1) {
      step.screen = [...mentions.numbers][0];
    }
    rawSteps.push(step);
  }

  const parsed = parseSteps(rawSteps);
  if (parsed === null) return { ok: false, reason: "invalid" };
  const steps = dropRedundantFocusScreen(parsed);
  for (const step of steps) {
    if (step.op === "window" && step.action === "move" && step.screen === undefined) return { ok: false, reason: "screen" };
    if (step.op === "type") {
      const words = normalise(step.text).split(" ");
      const onlyPronouns = words.every((w) => PRONOUNS.has(w));
      if (onlyPronouns || typedPlaceholder(step.text) || !typedTextFromUtterance(step.text, utterance)) return { ok: false, reason: "typed_text" };
    }
  }
  if (steps.some((s) => s.op === "press" && !PLANNER_KEY_SET.has(s.keys))) return { ok: false, reason: "keys" };
  if (!keysAreAsked(steps, utterance)) return { ok: false, reason: "keys" };
  const entered = withAskedEnter(steps, utterance);
  if (entered === null) return { ok: false, reason: "keys" };
  if (!typedWherePlaced(entered, utterance)) return { ok: false, reason: "order" };
  return { ok: true, steps: entered };
}

/** Words that ask for Enter, or a search or find that ends in one ("search for cats in the search box"). */
const ENTER_WORDS: readonly string[] = ["enter", "return", "search", "find", "send", "submit"];

/**
 * Enter sends a chat message or submits a form, so a plan presses it only when the request asks (live run,
 * 2026-11-25: "write hello in notepad" came back with an Enter on the end). An unasked Enter at the end is dropped;
 * anywhere else the plan is refused (null), since the steps after it were planned on top of it.
 */
function withAskedEnter(steps: Step[], utterance: string): Step[] | null {
  const heard = new Set(normalise(utterance).split(" "));
  if (ENTER_WORDS.some((w) => heard.has(w))) return steps;
  const isEnter = (s: Step): boolean => s.op === "press" && s.keys === "enter";
  const kept = steps.length > 0 && isEnter(steps[steps.length - 1]!) ? steps.slice(0, -1) : steps;
  return kept.length === 0 || kept.some(isEnter) ? null : kept;
}

const PLACE_LEADERS: ReadonlySet<string> = new Set(["the", "my", "a", "an"]);
const PLACE_APP_TAIL: ReadonlySet<string> = new Set(["app", "application", "window", "program"]);
/** Same limit as the grammar's: a place is a short name ("discord", "the search box", "visual studio code"). */
const MAX_PLACE_WORDS = 3;

function placeWords(words: string[]): string[] {
  let out = words.filter((w, i) => !(i === 0 && PLACE_LEADERS.has(w)));
  while (out.length > 1 && PLACE_APP_TAIL.has(out[out.length - 1]!)) out = out.slice(0, -1);
  return out;
}

/** "... in|into <place> [and press enter]" at the end of the request: the place's words, or null. */
function namedPlace(utterance: string): string[] | null {
  const words = normalise(utterance)
    .replace(/ (?:and |then |and then )?(?:press|hit) (?:enter|return)$/, "")
    .split(" ");
  for (let k = words.length - 2; k >= 1; k -= 1) {
    if (words[k] !== "in" && words[k] !== "into") continue;
    const place = placeWords(words.slice(k + 1));
    return place.length > 0 && place.length <= MAX_PLACE_WORDS ? place : null;
  }
  return null;
}

/**
 * "type hello in discord": text the request says to put somewhere must not be typed before a step that gets there
 * (live run, 2026-11-25: "type hello, then click discord" would type into whatever was in front). A type step passes
 * when an earlier open, focus or click names every word of the place, or when the place's words are part of the
 * typed text itself ("type see you in the morning" is one sentence).
 */
function typedWherePlaced(steps: Step[], utterance: string): boolean {
  const place = namedPlace(utterance);
  if (place === null) return true;
  let reached = false;
  for (const step of steps) {
    if (step.op === "open" || step.op === "focus" || step.op === "click") {
      const named = new Set(placeWords(normalise(step.what).split(" ")));
      if (place.every((w) => named.has(w))) reached = true;
    }
    if (step.op === "type" && !reached && !normalise(step.text).includes(place.join(" "))) return false;
  }
  return true;
}

/**
 * The user's words -> steps, or null when there is nothing to do: the model said so, it failed or timed out, or its
 * plan broke a rule. The caller shows "I didn't understand that" for null.
 */
export async function planWithBrain(text: string, ctx: PlanContext, brain: Brain): Promise<Step[] | null> {
  const request = text.trim();
  if (request === "" || request.length > MAX_REQUEST_CHARS) return null;
  let answer: unknown;
  try {
    answer = await brain.ask({
      system: plannerSystemPrompt(ctx),
      user: `Request: ${request}`,
      schema: plannerSchema(ctx),
      maxTokens: PLAN_MAX_TOKENS,
    });
  } catch {
    return null; // OllamaBrain has already logged the failure code
  }
  const check = validatePlan(answer, request, ctx);
  return check.ok ? pinNamedClose(request, check.steps) : null;
}

// A close that names a window (real-app run, 2026-11-13): the planner's window step has no name, so "close the
// calculator window" became "close the front window" and closed whatever was in front. Checked in code, not left to the
// prompt: the named window is focused right before the close (the run then acts on it), and when no window has that
// name the focus fails and nothing is closed.
const CLOSE_CLAUSE = /^(?:please |can you |could you )?(?:close|quit|exit) (?:the |my )?(.+?)(?: (?:window|app|application|program))?(?: for me)?(?: please)?$/;
/** Words that name no particular window: the front one, or several. */
const NOT_A_NAME = new Set(["this", "it", "that", "window", "this window", "that window", "the window", "everything", "all", "all windows", "them", "these", "those", "all of them"]);
const CLAUSE_BREAK = /,|;|\band then\b|\bthen\b|\band\b/;

/** The window a request names to close ("close the calculator window": "calculator"), or null. Pure. */
export function namedCloseTarget(request: string): string | null {
  for (const clause of request.toLowerCase().split(CLAUSE_BREAK)) {
    const m = CLOSE_CLAUSE.exec(normalise(clause).trim());
    if (!m) continue;
    const name = m[1]!.trim();
    if (NOT_A_NAME.has(name) || /\btabs?$/.test(name)) return null;
    return name;
  }
  return null;
}

/**
 * Puts a focus on the named window right before the plan's first window close, unless the plan already focuses it
 * there. Null when the plan has no room for the extra step (it is dropped whole, like any plan that breaks a rule).
 */
function pinNamedClose(request: string, steps: Step[]): Step[] | null {
  const name = namedCloseTarget(request);
  const at = steps.findIndex((s) => s.op === "window" && s.action === "close");
  if (name === null || at < 0) return steps;
  const before = steps[at - 1];
  if (before?.op === "focus" && normalise(before.what) === name) return steps;
  if (steps.length >= MAX_STEPS) return null;
  return [...steps.slice(0, at), { op: "focus", what: name }, ...steps.slice(at)];
}
