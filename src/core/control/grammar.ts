// The deterministic command grammar: what the user said -> steps, a meta command, or null (null goes to the AI
// planner). Instant and predictable, and every result is checked by `parseSteps` before it leaves. Pure: no node,
// electron or DOM imports.
import { isKeyChord, MAX_NUMBER, parseSteps } from "./steps";
import type { KeyChord, MouseButton, Parsed, ScrollAmount, Step, WindowAction } from "./steps";
import { otherScreen, parseScreenRef, type Layout } from "./screens";
import { normalise, numberFromWords } from "./text";

export interface GrammarContext {
  screens: number;
  head: boolean;
  numbersShown: boolean;
  awaitingConfirm: boolean;
  /** The numbered screens, so "left screen" is the one on the left. Without it, screen 1 is taken as the left-most. */
  layout?: Layout;
  /** The screen the user is on, for "the other screen". Without it, that phrase is not a command. */
  currentScreen?: number;
}

// ---------- vocabulary ----------

/**
 * Words that type the rest of the phrase as it was said. Not "write": "write an email to lee" is a request for the
 * planner, and typing it literally would put the user's instruction into their document.
 */
const TYPE_VERBS: ReadonlySet<string> = new Set(["type", "dictate"]);
const CLICK_VERBS: ReadonlySet<string> = new Set(["click", "tap", "select", "choose", "hit"]);
const OPEN_VERBS: ReadonlySet<string> = new Set(["open", "launch", "start", "run"]);
/** A word that starts another command: "open notepad and type hi" is two commands, not two apps. */
const FOLLOW_ON_COMMANDS: ReadonlySet<string> = new Set([
  "type", "write", "dictate", "press", "click", "tap", "select", "choose", "scroll", "close", "minimize", "minimise",
  "maximize", "maximise", "restore", "go", "search", "paste", "copy", "play", "save", "make", "create", "sort",
]);
/** Joining words said before the second command: "open notepad and then type hi". */
const FOLLOW_ON_JOINERS: ReadonlySet<string> = new Set(["then", "also"]);
/** Dropped from the edges of a command (and "um"/"uh" anywhere outside typed text). */
const EDGE_FILLERS: readonly (readonly string[])[] = [["could", "you"], ["can", "you"], ["please"], ["hey"], ["okay"], ["um"], ["uh"]];
const HESITATIONS: ReadonlySet<string> = new Set(["um", "uh"]);
/** Dropped from the front only (item 5, 2026-11-25): "so open notepad", "go ahead and open notepad". */
const LEADING_FILLERS: readonly (readonly string[])[] = [
  ["so"], ["would", "you"], ["will", "you"], ["go", "ahead", "and"], ["i", "want", "to"], ["i'd", "like", "to"], ["i", "would", "like", "to"],
];
/** Dropped from the end only, never from typed text: "open notepad for me", "open notepad thanks". */
const TRAILING_FILLERS: readonly (readonly string[])[] = [["for", "me"], ["thanks"], ["thank", "you"]];
/** Words that make no difference to a fixed phrase: "copy that", "close this tab", "hide the numbers". */
const FILLER_DETERMINERS: ReadonlySet<string> = new Set(["the", "this", "that", "my"]);
/** Dropped from the front of a target name ("click on the sign in button" -> "sign in button"). */
const TARGET_LEADERS: ReadonlySet<string> = new Set(["on", "the", "a", "an", "my"]);
/** Words a lone verb can be left with once "to screen two" is taken off: the whole command was "go to screen two". */
const MOVE_TO_SCREEN_VERBS: readonly (readonly string[])[] = [["switch"], ["switch", "over"], ["go"], ["focus"], ["change"]];

/** A repeated phrase may end in a cut-off word ("minimize minim"); the cut-off must be at least this long. */
const REPEAT_PREFIX_MIN_CHARS = 4;

/** Recogniser spellings of the click words, only looked for where the verb is (the first two words). */
const VERB_SPELLINGS: Record<string, string> = {
  clique: "click", klick: "click", clic: "click", clik: "click", cliq: "click", clack: "click",
  dubble: "double", doble: "double", dobble: "double", doubel: "double", duble: "double", doubled: "double",
  opens: "open", oppen: "open",
};

/**
 * Unambiguous mishearings (measured on the pinned speech model) that cannot be another command. Applied to the
 * whole phrase with word boundaries, never to typed text.
 */
const PHRASE_FIXES: readonly (readonly [string, string])[] = [
  ["no pad", "notepad"],
  ["down loads", "downloads"],
  ["spatifi", "spotify"],
  ["newtop", "new tab"],
  ["new tap", "new tab"],
  ["close tap", "close tab"],
];

/** Whole-utterance mishearings: the entire phrase must be this, so ordinary words inside a sentence are untouched. */
const WHOLE_PHRASE_ALIASES: Record<string, string> = {
  "i'd numbers": "hide numbers",
  "id numbers": "hide numbers",
  peace: "paste",
  until: "undo",
  hell: "help",
  "a skave": "escape",
  escapes: "escape",
  kencil: "cancel",
  kenself: "cancel",
  confirmed: "confirm",
};

// ---------- tokens ----------

interface Tok {
  raw: string;
  norm: string;
}

function tokenise(text: string): Tok[] {
  const toks: Tok[] = [];
  for (const raw of text.trim().split(/\s+/)) {
    const norm = normalise(raw);
    if (norm !== "") toks.push({ raw, norm });
  }
  return toks;
}

function startsWithWords(toks: Tok[], filler: readonly string[], at: number): boolean {
  return filler.every((w, i) => toks[at + i]?.norm === w);
}

function stripLeadingFillers(toks: Tok[]): Tok[] {
  let out = toks;
  for (let changed = true; changed && out.length > 0; ) {
    changed = false;
    for (const filler of [...EDGE_FILLERS, ...LEADING_FILLERS]) {
      if (out.length >= filler.length && startsWithWords(out, filler, 0)) {
        out = out.slice(filler.length);
        changed = true;
        break;
      }
    }
  }
  return out;
}

function stripTrailingFillers(toks: Tok[]): Tok[] {
  let out = toks;
  for (let changed = true; changed && out.length > 1; ) {
    changed = false;
    for (const filler of [...EDGE_FILLERS, ...TRAILING_FILLERS]) {
      if (out.length > filler.length && startsWithWords(out, filler, out.length - filler.length)) {
        out = out.slice(0, out.length - filler.length);
        changed = true;
        break;
      }
    }
  }
  return out;
}

/** Words for matching: hyphens split ("double-click" -> double click). */
function toWords(toks: Tok[]): string[] {
  return toks.flatMap((t) => t.norm.split(/[ -]/)).filter((w) => w.length > 0);
}

/** "Stop, stop." -> "stop"; "double click double click" -> "double click"; "minimize minim" -> "minimize". */
function collapseRepeat(words: string[]): string[] {
  for (let i = 1; i < words.length; i += 1) {
    const a = words.slice(0, i);
    const b = words.slice(i);
    if (b.length !== a.length) continue;
    const last = a.length - 1;
    const same = a.every((w, k) => (k < last ? w === b[k] : w === b[k] || (b[k]!.length >= REPEAT_PREFIX_MIN_CHARS && w.startsWith(b[k]!))));
    if (same) return a;
  }
  return words;
}

function fixVerbSpelling(words: string[]): string[] {
  return words.map((w, i) => (i < 2 ? (VERB_SPELLINGS[w] ?? w) : w));
}

function applyPhraseFixes(words: string[]): string[] {
  let phrase = ` ${words.join(" ")} `;
  for (const [from, to] of PHRASE_FIXES) phrase = phrase.split(` ${from} `).join(` ${to} `);
  const fixed = phrase.trim();
  const whole = WHOLE_PHRASE_ALIASES[fixed];
  return (whole ?? fixed).split(" ").filter((w) => w.length > 0);
}

// ---------- numbers ----------

const ORDINAL_NUMBERS: Record<string, string> = {
  first: "one", second: "two", third: "three", fourth: "four", fifth: "five", sixth: "six", seventh: "seven",
  eighth: "eight", ninth: "nine", tenth: "ten", eleventh: "eleven", twelfth: "twelve", thirteenth: "thirteen",
  fourteenth: "fourteen", fifteenth: "fifteen", sixteenth: "sixteen", seventeenth: "seventeen", eighteenth: "eighteen",
  nineteenth: "nineteen", twentieth: "twenty",
};
/** Homophones a recogniser writes for a number; only used where a number badge is expected. */
const NUMBER_HOMOPHONES: Record<string, string> = { won: "one", for: "four", ate: "eight" };

/** A badge number (1..MAX_NUMBER) from spoken words: "twelve", "12", "too", "twelfth"; null if it is not one. */
function badgeNumber(said: string[]): number | null {
  // "the second one": "one" after an ordinal is the thing, not part of the number ("twenty one" stays 21).
  const n = said.length;
  const words = n >= 2 && said[n - 1] === "one" && ORDINAL_NUMBERS[said[n - 2]!] !== undefined ? said.slice(0, -1) : said;
  if (words.length === 0) return null;
  const mapped = words.map((w) => ORDINAL_NUMBERS[w] ?? NUMBER_HOMOPHONES[w] ?? w);
  const value = numberFromWords(mapped.join(" "));
  return value !== null && value >= 1 && value <= MAX_NUMBER ? value : null;
}

// ---------- keys ----------

const KEY_NAMES: Record<string, KeyChord> = {
  enter: "enter", return: "enter", tab: "tab", escape: "escape", esc: "escape", backspace: "backspace",
  delete: "delete", del: "delete", space: "space", spacebar: "space", "space bar": "space",
  up: "up", "up arrow": "up", down: "down", "down arrow": "down", left: "left", "left arrow": "left",
  right: "right", "right arrow": "right", home: "home", end: "end",
  "page up": "pageup", pageup: "pageup", "page down": "pagedown", pagedown: "pagedown", f5: "f5", f11: "f11",
};

/** "enter" | "control c" | "alt left" | "page down" -> a chord from the allowlist, else null. */
function keyFromWords(words: string[]): KeyChord | null {
  if (words.length === 0) return null;
  const direct = KEY_NAMES[words.join(" ")];
  if (direct) return direct;
  const mapped = words.map((w) => (w === "control" ? "ctrl" : w === "windows" || w === "super" ? "win" : w === "alternate" ? "alt" : w));
  const chord = mapped.join("+");
  return isKeyChord(chord) ? chord : null;
}

/** Fixed phrases (after dropping "the/this/that/my") that press a key. Bare one-word forms are the common ones. */
const SHORTCUTS: Record<string, KeyChord> = {
  copy: "ctrl+c", paste: "ctrl+v", cut: "ctrl+x", undo: "ctrl+z", redo: "ctrl+y", "select all": "ctrl+a",
  save: "ctrl+s", "save file": "ctrl+s", "save it": "ctrl+s", "save document": "ctrl+s", find: "ctrl+f", print: "ctrl+p",
  "new tab": "ctrl+t", "open new tab": "ctrl+t", "close tab": "ctrl+w", "reopen tab": "ctrl+shift+t",
  "reopen closed tab": "ctrl+shift+t", "restore closed tab": "ctrl+shift+t", "next tab": "ctrl+tab",
  "previous tab": "ctrl+shift+tab", "prior tab": "ctrl+shift+tab", "new window": "ctrl+n",
  "go back": "alt+left", "go forward": "alt+right",
  refresh: "f5", reload: "f5", "refresh page": "f5", "reload page": "f5",
  "address bar": "ctrl+l", "go to address bar": "ctrl+l", "focus address bar": "ctrl+l",
  "zoom in": "ctrl+plus", "zoom out": "ctrl+minus",
  "full screen": "f11", fullscreen: "f11", "exit full screen": "f11",
  "switch window": "alt+tab", "alt tab": "alt+tab",
  enter: "enter", escape: "escape", esc: "escape",
  "page up": "pageup", "page down": "pagedown",
};

// ---------- meta ----------

const OFF_PHRASES: ReadonlySet<string> = new Set([
  "stop listening", "turn off", "turn it off", "switch off", "stop voice control", "turn off voice control",
  "turn voice control off", "stop listening to me", "go to sleep",
]);
const CANCEL_PHRASES: ReadonlySet<string> = new Set(["stop", "cancel", "never mind", "nevermind", "stop it", "cancel it", "abort"]);
const CONFIRM_ALWAYS: ReadonlySet<string> = new Set(["confirm"]);
const CONFIRM_WHEN_ASKED: ReadonlySet<string> = new Set(["yes", "yeah", "yep", "sure", "do it", "go ahead", "yes do it", "confirm it"]);
const DENY_WHEN_ASKED: ReadonlySet<string> = new Set(["no", "nope", "no thanks"]);

function metaOf(cw: string[], ctx: GrammarContext): Parsed | null {
  const phrase = cw.join(" ");
  if (OFF_PHRASES.has(phrase)) return { kind: "meta", meta: "off" };
  if (CANCEL_PHRASES.has(phrase)) return { kind: "meta", meta: "cancel" };
  if (CONFIRM_ALWAYS.has(phrase)) return { kind: "meta", meta: "confirm" };
  if (ctx.awaitingConfirm) {
    if (CONFIRM_WHEN_ASKED.has(phrase)) return { kind: "meta", meta: "confirm" };
    if (DENY_WHEN_ASKED.has(phrase)) return { kind: "meta", meta: "cancel" };
  }
  return null;
}

// ---------- the rest of the table ----------

const HELP_PHRASES: ReadonlySet<string> = new Set([
  "help", "what can i say", "what can you do", "show help", "show commands", "list commands", "open help",
  "show me what i can say", "what do i say",
]);
const SHOW_NUMBER_PHRASES: ReadonlySet<string> = new Set([
  "show numbers", "show number", "numbers", "show me numbers", "number everything", "turn on numbers", "numbers on",
]);
const HIDE_NUMBER_PHRASES: ReadonlySet<string> = new Set([
  "hide numbers", "hide number", "numbers off", "remove numbers", "clear numbers", "turn off numbers", "hide the numbers",
]);

interface ButtonSplit {
  button: MouseButton;
  verb: string;
  rest: string[];
}

/** "double click x" / "right click x" / "click x" / "tap x" ... -> the button and what follows. */
function splitButton(cw: string[]): ButtonSplit | null {
  const [first, second] = cw;
  if (first === "double" && second === "click") return { button: "double", verb: "click", rest: cw.slice(2) };
  if (first === "right" && second === "click") return { button: "right", verb: "click", rest: cw.slice(2) };
  if (first === "left" && second === "click") return { button: "left", verb: "click", rest: cw.slice(2) };
  if (first !== undefined && CLICK_VERBS.has(first)) return { button: "left", verb: first, rest: cw.slice(1) };
  return null;
}

function stripTargetLeaders(words: string[]): string[] {
  let at = 0;
  while (at < words.length && TARGET_LEADERS.has(words[at]!)) at += 1;
  return words.slice(at);
}

function numberStep(cw: string[], ctx: GrammarContext): Step[] | null {
  if (!ctx.numbersShown) return null;
  const bare = cw[0] === "number" ? badgeNumber(cw.slice(1)) : badgeNumber(cw);
  if (bare !== null) return [{ op: "clickNumber", n: bare, button: "left" }];
  const split = splitButton(cw);
  if (!split) return null;
  const rest = split.rest[0] === "number" ? split.rest.slice(1) : split.rest;
  const n = badgeNumber(rest);
  return n === null ? null : [{ op: "clickNumber", n, button: split.button }];
}

function pointerStep(words: string[], cw: string[]): Step[] | null {
  if (words.length === 2 && words[0] === "open" && (words[1] === "it" || words[1] === "this" || words[1] === "that")) {
    return [{ op: "clickHere", button: "left" }];
  }
  const split = splitButton(cw);
  if (!split) return null;
  const here = split.rest.length === 0 || (split.rest.length === 1 && (split.rest[0] === "it" || split.rest[0] === "here" || split.rest[0] === "there"));
  if (!here) return null;
  // "select/choose/hit" alone is not a click; "select it" is.
  if (split.rest.length === 0 && split.verb !== "click" && split.verb !== "tap") return null;
  return [{ op: "clickHere", button: split.button }];
}

function shortcutStep(cw: string[]): Step[] | null {
  const fixed = SHORTCUTS[cw.join(" ")];
  if (fixed) return [{ op: "press", keys: fixed }];
  if (cw[0] === "press" || cw[0] === "hit") {
    const chord = keyFromWords(cw.slice(1));
    if (chord) return [{ op: "press", keys: chord }];
  }
  return null;
}

const LITTLE_WORDS: ReadonlySet<string> = new Set(["little", "bit", "slightly", "tiny"]);
const LOT_WORDS: ReadonlySet<string> = new Set(["lot", "lots", "far", "way"]);
const SCROLL_NOISE: ReadonlySet<string> = new Set(["a", "to", "of", "the", "all", "by"]);

function scrollStep(cw: string[]): Step[] | null {
  if (cw[0] !== "scroll") return null;
  const rest = cw.slice(1);
  if (rest.length === 0) return null;
  const allTheWay = rest.includes("all") && rest.includes("way");
  const wordsLeft = rest.filter((w) => !SCROLL_NOISE.has(w));
  const direction = wordsLeft.find((w) => w === "up" || w === "down");
  if (wordsLeft.includes("top") || (allTheWay && direction === "up")) return [{ op: "scroll", direction: "up", amount: "top" }];
  if (wordsLeft.includes("bottom") || (allTheWay && direction === "down")) return [{ op: "scroll", direction: "down", amount: "bottom" }];
  if (direction === undefined) return null;
  let amount: ScrollAmount = "normal";
  for (const w of wordsLeft) {
    if (LITTLE_WORDS.has(w)) amount = "little";
    else if (LOT_WORDS.has(w)) amount = "lot";
    else if (w !== "up" && w !== "down" && w !== "another") return null;
  }
  return [{ op: "scroll", direction: direction === "up" ? "up" : "down", amount }];
}

const WINDOW_VERBS: Record<string, WindowAction> = {
  minimize: "minimize", minimise: "minimize", maximize: "maximize", maximise: "maximize", restore: "restore",
};
const WINDOW_OBJECTS: ReadonlySet<string> = new Set(["window", "it", "app"]);
const MOVE_VERBS: ReadonlySet<string> = new Set(["move", "send", "put"]);

function windowStep(cw: string[]): Step[] | null {
  const [verb, ...rest] = cw;
  if (verb === undefined) return null;
  if (verb === "close" && rest.length === 1 && rest[0] === "window") return [{ op: "window", action: "close" }];
  const simple = WINDOW_VERBS[verb];
  if (simple && (rest.length === 0 || (rest.length === 1 && WINDOW_OBJECTS.has(rest[0]!)))) return [{ op: "window", action: simple }];
  if (verb === "snap") {
    const words = rest.filter((w) => !WINDOW_OBJECTS.has(w) && w !== "to");
    if (words.length === 1 && (words[0] === "left" || words[0] === "right")) {
      return [{ op: "window", action: words[0] === "left" ? "snapLeft" : "snapRight" }];
    }
    return null;
  }
  if (MOVE_VERBS.has(verb)) {
    const words = rest.filter((w) => !WINDOW_OBJECTS.has(w) && w !== "over" && w !== "to");
    if (words.length === 0) return [{ op: "window", action: "move" }]; // needs its screen; checked by the caller
  }
  return null;
}

/** What follows "type": the words to type, and whether "and press enter" ended the phrase. */
function typeBody(toks: Tok[]): { body: Tok[]; pressEnter: boolean } | null {
  if (toks.length < 2 || !TYPE_VERBS.has(toks[0]!.norm)) return null;
  const body = toks.slice(1);
  const n = body.length;
  if (n >= 4) {
    const [a, b, c] = [body[n - 3]!.norm, body[n - 2]!.norm, body[n - 1]!.norm];
    if ((a === "and" || a === "then") && (b === "press" || b === "hit") && (c === "enter" || c === "return")) {
      return { body: body.slice(0, n - 3), pressEnter: true };
    }
  }
  return { body, pressEnter: false };
}

/** The raw words as typed text. The recogniser's closing full stop or comma is not part of what the user wants typed. */
function typedText(body: Tok[]): string {
  return body.map((t) => t.raw).join(" ").replace(/^[\s"“”]+|[\s"“”]+$/g, "").replace(/[.,!?;:]+$/, "").trim();
}

function typed(text: string, pressEnter: boolean): Step[] | null {
  if (text === "") return null;
  const steps: Step[] = [{ op: "type", text }];
  if (pressEnter) steps.push({ op: "press", keys: "enter" });
  return steps;
}

/** The last word of a place to type into on screen: "the search box", "the address bar". */
const FIELD_WORDS: ReadonlySet<string> = new Set(["box", "field", "bar", "area"]);
const INTO_WORDS: ReadonlySet<string> = new Set(["in", "into"]);
/** Words at the end of a window name that say it is an app: "in the discord app". */
const APP_TAIL: ReadonlySet<string> = new Set(["app", "application", "window", "program"]);
/** Longest place name after "in" ("visual studio code", "the message box"). */
const MAX_PLACE_WORDS = 3;

/** "<text> in|into <place>" at the end of the typed words: the text, and the place's words (leaders dropped). */
function splitPlace(body: Tok[]): { text: string; place: string[] } | null {
  for (let k = body.length - 2; k >= 1; k -= 1) {
    if (!INTO_WORDS.has(body[k]!.norm)) continue;
    const place = stripTargetLeaders(body.slice(k + 1).map((t) => t.norm));
    const text = typedText(body.slice(0, k));
    if (place.length === 0 || place.length > MAX_PLACE_WORDS || text === "") return null;
    return { text, place };
  }
  return null;
}

/**
 * "type|dictate <text>" with an optional trailing "and press enter". Raw tokens keep the transcript's casing.
 * "type cats in the search box" clicks the box first: the place must end the phrase and end in box, field, bar or area.
 */
function typeSteps(toks: Tok[]): Step[] | null {
  const parts = typeBody(toks);
  if (!parts) return null;
  const at = splitPlace(parts.body);
  if (at && FIELD_WORDS.has(at.place[at.place.length - 1]!)) {
    const steps = typed(at.text, parts.pressEnter);
    return steps && [{ op: "click", what: at.place.join(" "), button: "left" }, ...steps];
  }
  return typed(typedText(parts.body), parts.pressEnter);
}

/**
 * "type hello in notepad": the window it may mean, and the steps for typing there (focus it, then type). Null when the
 * phrase has no "in|into <name>" at its end, or the name is a place on screen ("the search box", handled by the
 * grammar itself). The grammar's own reading types the whole phrase; the voice controller takes this one only when a
 * window with that name is open, because "type see you in the morning" names no window.
 */
export function typeIntoWindow(text: string): { window: string; steps: Step[] } | null {
  const parts = typeBody(stripLeadingFillers(tokenise(text)));
  if (!parts) return null;
  const at = splitPlace(parts.body);
  if (!at) return null;
  let place = at.place;
  while (place.length > 1 && APP_TAIL.has(place[place.length - 1]!)) place = place.slice(0, -1);
  if (FIELD_WORDS.has(place[place.length - 1]!)) return null;
  const steps = typed(at.text, parts.pressEnter);
  if (!steps) return null;
  const window = place.join(" ");
  const valid = parseSteps([{ op: "focus", what: window }, ...steps]);
  return valid ? { window, steps: valid } : null;
}

/** Asking to see the last answer again (item 6, 2026-11-25). */
const REPEAT_PHRASES: ReadonlySet<string> = new Set([
  "say that again", "say it again", "repeat that", "repeat it", "repeat", "what did you say", "what was that",
  "show that again", "show it again", "show me that again", "come again", "one more time",
]);

/** True when the phrase asks for the last answer again ("can you say that again"); typed text never does. */
export function isRepeatRequest(text: string): boolean {
  const prepared = prepare(text);
  return prepared?.kind === "words" && REPEAT_PHRASES.has(prepared.words.join(" "));
}

/** "click the search box and type cats": the click, then the typed words (raw casing), from the joiner on. */
const TYPE_JOINERS: ReadonlySet<string> = new Set(["and", "then"]);

function clickThenType(text: string, ctx: GrammarContext): Step[] | null {
  const toks = stripLeadingFillers(tokenise(text));
  const at = toks.findIndex((t, i) => i >= 2 && TYPE_VERBS.has(t.norm) && TYPE_JOINERS.has(toks[i - 1]!.norm));
  if (at < 0) return null;
  let cut = at - 1;
  if (toks[cut]!.norm === "then" && toks[cut - 1]?.norm === "and") cut -= 1;
  const left = parseCommand(toks.slice(0, cut).map((t) => t.raw).join(" "), ctx);
  if (left?.kind !== "steps" || left.steps.length !== 1 || left.steps[0]!.op !== "click") return null;
  const right = typeSteps(toks.slice(at));
  return right && [left.steps[0]!, ...right];
}

function openSteps(words: string[]): Step[] | null {
  const verbLength = verbPrefixLength(words, [["bring", "up"], ["pull", "up"], ["go", "to"]], OPEN_VERBS);
  if (verbLength === 0) return null;
  let targetWords = words.slice(verbLength);
  if (targetWords[0] === "up" && OPEN_VERBS.has(words[0]!)) targetWords = targetWords.slice(1);
  const parts: string[][] = [[]];
  for (const w of targetWords) {
    if (w === "and") parts.push([]);
    else parts[parts.length - 1]!.push(w);
  }
  // Not an app list: the planner gets the whole phrase, so no part of it is opened as an app by mistake.
  const lead = (part: string[]): string | undefined => (part[0] !== undefined && FOLLOW_ON_JOINERS.has(part[0]) ? part[1] : part[0]);
  if (parts.slice(1).some((part) => { const w = lead(part); return w !== undefined && FOLLOW_ON_COMMANDS.has(w); })) return null;
  const steps: Step[] = [];
  for (const part of parts) {
    let p = part;
    // "open chrome and open spotify": a repeated verb in a later part.
    const again = verbPrefixLength(p, [["bring", "up"], ["pull", "up"], ["go", "to"]], OPEN_VERBS);
    if (again > 0) p = p.slice(again);
    p = stripTargetLeaders(p);
    if (p.length === 0) return null;
    steps.push({ op: "open", what: p.join(" ") });
  }
  return steps;
}

function verbPrefixLength(words: string[], pairs: readonly (readonly string[])[], singles: ReadonlySet<string>): number {
  for (const pair of pairs) if (pair.every((w, i) => words[i] === w)) return pair.length;
  return words[0] !== undefined && singles.has(words[0]) ? 1 : 0;
}

function focusStep(words: string[]): Step[] | null {
  let at = 0;
  if (words[0] === "switch" && words[1] === "over" && words[2] === "to") at = 3;
  else if (words[0] === "switch" && words[1] === "to") at = 2;
  else if (words[0] === "focus") at = words[1] === "on" ? 2 : 1;
  else return null;
  const target = stripTargetLeaders(words.slice(at));
  return target.length === 0 ? null : [{ op: "focus", what: target.join(" ") }];
}

function clickStep(words: string[], cw: string[]): Step[] | null {
  // "press" reaches here only when it did not name a key: "press me" is a click on a thing called that.
  const asPress = cw[0] === "press" ? ["click", ...cw.slice(1)] : cw;
  const split = splitButton(asPress);
  if (!split || words[0] !== cw[0]) return null;
  // Words, not cw, so a name such as "that thing" keeps its determiner.
  const commandWords = words[1] === "click" && (words[0] === "double" || words[0] === "right" || words[0] === "left") ? 2 : 1;
  const target = stripTargetLeaders(words.slice(commandWords));
  return target.length === 0 ? null : [{ op: "click", what: target.join(" "), button: split.button }];
}

/** Everything after meta and the screen reference. `words` are the matching words, `toks` the original tokens. */
function core(words: string[], ctx: GrammarContext): Step[] | null {
  const cw = words.filter((w) => !FILLER_DETERMINERS.has(w));
  const phrase = cw.join(" ");
  if (HELP_PHRASES.has(phrase)) return [{ op: "help" }];
  return (
    numberStep(cw, ctx) ??
    pointerStep(words, cw) ??
    shortcutStep(cw) ??
    scrollStep(cw) ??
    windowStep(cw) ??
    (HIDE_NUMBER_PHRASES.has(phrase) ? [{ op: "hideNumbers" } as Step] : null) ??
    (SHOW_NUMBER_PHRASES.has(phrase) ? [{ op: "showNumbers" } as Step] : null) ??
    focusStep(words) ??
    openSteps(words) ??
    clickStep(words, cw)
  );
}

/** Puts the screen the user named onto the steps that take one, or in front as a `focusScreen` step. */
function withScreen(steps: Step[], screen: number): Step[] {
  let used = false;
  const out = steps.map((s): Step => {
    if ((s.op === "open" || s.op === "showNumbers") && s.screen === undefined) {
      used = true;
      return { ...s, screen };
    }
    if (s.op === "window" && s.action === "move" && s.screen === undefined) {
      used = true;
      return { ...s, screen };
    }
    return s;
  });
  return used ? out : [{ op: "focusScreen", screen }, ...out];
}

/** A move with no screen (or any step list parseSteps rejects) is not a command. */
function finish(steps: Step[] | null): Parsed | null {
  if (steps === null) return null;
  if (steps.some((s) => s.op === "window" && s.action === "move" && s.screen === undefined)) return null;
  const valid = parseSteps(steps);
  return valid === null || valid.length === 0 ? null : { kind: "steps", steps: valid };
}

function isMoveToScreenVerb(rest: string[]): boolean {
  return MOVE_TO_SCREEN_VERBS.some((v) => v.length === rest.length && v.every((w, i) => rest[i] === w));
}

/** A transcript made ready for matching: typed text keeps its tokens as said; anything else becomes matching words. */
type Prepared = { kind: "typed"; toks: Tok[] } | { kind: "words"; words: string[] };

/** Null: nothing is left once the fillers are gone. */
function prepare(text: string): Prepared | null {
  let toks = stripLeadingFillers(tokenise(text));
  if (toks.length === 0) return null;

  // Typed text is the user's own words: no fixes, no screen reference, no repeat collapsing.
  if (TYPE_VERBS.has(toks[0]!.norm)) return { kind: "typed", toks };

  toks = stripTrailingFillers(toks).filter((t) => !HESITATIONS.has(t.norm));
  let words = applyPhraseFixes(collapseRepeat(fixVerbSpelling(toWords(toks))));
  words = fixVerbSpelling(words);
  return words.length === 0 ? null : { kind: "words", words };
}

/**
 * True when the phrase names "the other screen" and the context does not yet say which screen the user is on, so the
 * caller should find that out and parse again. Typed text never names a screen.
 */
export function needsCurrentScreen(text: string, ctx: GrammarContext): boolean {
  if (ctx.currentScreen !== undefined || ctx.screens < 2) return false;
  const prepared = prepare(text);
  if (prepared?.kind !== "words") return false;
  return parseScreenRef(prepared.words, ctx.screens, ctx.layout)?.screen === "other";
}

/**
 * Turns a transcript into steps, a meta command, or null. Order matters: meta, numbers, pointer phrases, named
 * shortcuts and keys, scroll, window, type, show/hide numbers, focus, open, click, bare screen.
 */
export function parseCommand(text: string, ctx: GrammarContext): Parsed | null {
  const parsed = parseWords(text, ctx);
  if (!text.includes(",")) return parsed;
  // The recogniser writes a pause as a comma ("Open Notepad, Calculator, and Paint"), and words lose their commas, so
  // the list would merge into one app ("notepad calculator"). Read each comma as "and", but only take that reading
  // when it is a longer list of opens and nothing else: typed text and other commands keep their commas.
  const listed = parseWords(text.replace(/\s*,\s*(?:and\s+)?/gi, " and "), ctx);
  const opens = (p: Parsed | null): number => (p?.kind === "steps" && p.steps.every((s) => s.op === "open") ? p.steps.length : 0);
  return opens(listed) > opens(parsed) && (parsed === null || opens(parsed) > 0) ? listed : parsed;
}

function parseWords(text: string, ctx: GrammarContext): Parsed | null {
  const prepared = prepare(text);
  if (prepared === null) return null;
  if (prepared.kind === "typed") return finish(typeSteps(prepared.toks));
  const { words } = prepared;

  const meta = metaOf(
    words.filter((w) => !FILLER_DETERMINERS.has(w)),
    ctx,
  );
  if (meta) return meta;

  const thenType = clickThenType(text, ctx);
  if (thenType) return finish(thenType);

  const ref = parseScreenRef(words, ctx.screens, ctx.layout);
  // "The other screen" is only a screen once the screen the user is on is known.
  const screen = ref === null ? null : ref.screen === "other" ? otherScreen(ctx.currentScreen, ctx.screens) : ref.screen;
  if (ref && screen !== null) {
    const restWords = fixVerbSpelling(ref.rest.map((w) => normalise(w)).filter((w) => w.length > 0));
    if (restWords.length === 0 || isMoveToScreenVerb(restWords)) return finish([{ op: "focusScreen", screen }]);
    const steps = core(restWords, ctx);
    if (steps !== null) return finish(withScreen(steps, screen));
    // Not a command once the screen words are gone: they may be part of a name ("click screen two").
  }
  return finish(core(words, ctx));
}
