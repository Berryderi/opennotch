// The risky-click rule (guardrail 6) and the fixed refusal codes with the pill text each one shows. Pure: no node,
// electron or DOM imports.
//
// Nothing here ever contains text read from the screen: a refusal is a code from a closed list, and its pill text is
// written in this file, so a page or window title cannot reach the pill or the log through a failure message.
/**
 * Words (or two-word phrases) that make a click need "confirm" when they appear in the element's own name. Whole
 * words only: "pay" is risky, "paypal" and "payment" are not matched by it. Plain plurals and the spaced or joined
 * spellings of the compound ones ("logout", "check out") are folded in by `isRiskyName`.
 */
export const RISKY_WORDS: readonly string[] = [
  "delete", "remove", "send", "submit", "pay", "buy", "purchase", "order", "checkout", "uninstall", "format",
  "erase", "sign out", "log out", "shut down", "restart", "post", "publish", "transfer", "install", "allow",
];

/** Other spellings of the same actions that a screen may use. They only add to the list above. */
const RISKY_SPELLINGS: readonly string[] = ["logout", "signout", "shutdown", "check out", "log off", "sign off"];

/**
 * Every character that does not show: format characters (direction marks, zero-width, tags), fillers and variation
 * selectors (Unicode's "default ignorable"), the blank braille cell, and control characters that are not spaces.
 */
// eslint-disable-next-line no-control-regex
export const HIDDEN_CHARS = /[\p{Default_Ignorable_Code_Point}\p{Cf}\u2800]|(?!\s)\p{Cc}/gu;
/** Stands where hidden characters were: inside a word it is passed over, between two words it separates them. */
const GAP = "\u0001";

/**
 * Cyrillic and Greek lower-case letters that look like Latin ones, so "Dеlete" (Cyrillic e) is still "delete".
 * Folding only adds matches: at worst a name in those alphabets asks for "confirm" when it did not need to.
 */
const LOOKALIKES: Readonly<Record<string, string>> = {
  "а": "a", "е": "e", "о": "o", "р": "p", "с": "c", "у": "y", "х": "x",
  "і": "i", "ј": "j", "ѕ": "s", "ԁ": "d", "ӏ": "l", "ԛ": "q", "ԝ": "w",
  "в": "b", "к": "k", "м": "m", "н": "h", "т": "t", "є": "e", "ї": "i",
  "α": "a", "ε": "e", "ο": "o", "ρ": "p", "τ": "t", "ι": "i", "κ": "k",
  "ν": "v", "υ": "u", "χ": "x", "β": "b", "η": "n", "μ": "u", "ω": "w",
};
const LOOKALIKE = new RegExp(`[${Object.keys(LOOKALIKES).join("")}]`, "g");

/** Lower case, accents off, look-alikes folded, hidden characters marked. */
function folded(name: string): string {
  return name
    .normalize("NFKD")
    .replace(HIDDEN_CHARS, GAP)
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(LOOKALIKE, (ch) => LOOKALIKES[ch] ?? ch);
}

/** A phrase as a whole word or words, plain plural included, with or without gaps inside. */
function pattern(phrase: string): RegExp {
  const words = phrase.split(" ").map((w) => `${[...w].join(`${GAP}*`)}(?:${GAP}*(?:e${GAP}*)?s)?`);
  return new RegExp(`(?<![\\p{L}\\p{N}])${words.join("[^\\p{L}\\p{N}]+")}(?![\\p{L}\\p{N}])`, "u");
}

const PATTERNS = [...RISKY_WORDS, ...RISKY_SPELLINGS].map((phrase) => ({ phrase, find: pattern(phrase) }));

/**
 * The risky word or phrase the element's name contains as whole words ("Delete account", "Sign out", "Place order"),
 * from the lists above, or null. Compared in lower case without accents, and characters that do not show neither hide
 * a word nor join two. A check on the real name, in code, never on what a plan or a model says.
 */
export function riskyWordIn(name: string): string | null {
  const text = folded(name);
  return PATTERNS.find((p) => p.find.test(text))?.phrase ?? null;
}

export function isRiskyName(name: string): boolean {
  return riskyWordIn(name) !== null;
}

// ---------- refusals ----------

export const REFUSAL_CODES = [
  "elevated", "blocked", "changed", "password", "gone", "not_found", "unsure_open", "none_open", "launch_failed",
  "no_window", "cancelled", "mouse", "timeout", "helper", "not_understood", "no_pointer", "moved", "unreadable",
  "terminal_line", "focus_moved",
] as const;

export type RefusalCode = (typeof REFUSAL_CODES)[number];

/** The pill text for each fixed outcome code. Plain words; none of them is built from anything read off the screen. */
export const REFUSALS: Readonly<Record<RefusalCode, string>> = {
  elevated: "That window is running as administrator, so I can't control it",
  blocked: "Windows wouldn't let me do that",
  changed: "Another window came to the front, so I stopped",
  password: "That is a password box, so I won't type there",
  gone: "That window has closed",
  not_found: "I couldn't find that on the screen",
  unsure_open: "I'm not sure which app you mean, so I didn't open anything",
  none_open: "I couldn't find an app with that name",
  launch_failed: "I couldn't open that",
  no_window: "I couldn't find a window to use",
  cancelled: "Stopped",
  mouse: "You moved the mouse, so I stopped",
  timeout: "No answer in time, so I stopped",
  helper: "The control helper isn't responding",
  not_understood: "I didn't understand that",
  no_pointer: "The head pointer isn't ready yet",
  moved: "What was there changed, so I didn't click",
  focus_moved: "What had the keyboard changed, so I didn't press the key",
  unreadable: "I couldn't check what was there, so I didn't click",
  terminal_line: "In a command window I press Enter only on a line I typed and showed you",
};

const REFUSAL_SET: ReadonlySet<string> = new Set(REFUSAL_CODES);

export function isRefusalCode(code: string): code is RefusalCode {
  return REFUSAL_SET.has(code);
}

/** Text for an outcome's `reason`; a code outside the list (which should not happen) gets a generic line. */
export function refusalText(code: string): string {
  return isRefusalCode(code) ? REFUSALS[code] : "Something went wrong, so I stopped";
}
