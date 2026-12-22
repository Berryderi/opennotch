// The risky-click rule (guardrail 6) and the fixed refusal codes with the pill text each one shows. Pure: no node,
// electron or DOM imports.
//
// Nothing here ever contains text read from the screen: a refusal is a code from a closed list, and its pill text is
// written in this file, so a page or window title cannot reach the pill or the log through a failure message.
import { normalise } from "./text";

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

/** Marks that combine with a letter (accents) and zero-width or soft-hyphen characters that hide a word from a match. */
const INVISIBLE = /[̀-ͯ­​-‏⁠﻿]/g;
/** Separators inside one written word: "sign-out", "log_out", "delete/remove". */
const WORD_PARTS = /[._\-/:@]/;
const PLURAL_ENDINGS = ["s", "es"] as const;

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

function tokensOf(name: string): string[] {
  const folded = name.toLowerCase().replace(LOOKALIKE, (ch) => LOOKALIKES[ch] ?? ch);
  const flat = normalise(folded.normalize("NFKD").replace(INVISIBLE, ""));
  if (flat === "") return [];
  const out: string[] = [];
  for (const token of flat.split(" ")) {
    const parts = token.split(WORD_PARTS).filter((p) => p !== "");
    out.push(...(parts.length > 0 ? parts : [token]));
  }
  return out;
}

const PHRASES: readonly (readonly string[])[] = [...RISKY_WORDS, ...RISKY_SPELLINGS].map((p) => p.split(" "));

function tokenIs(token: string, word: string): boolean {
  return token === word || PLURAL_ENDINGS.some((end) => token === word + end);
}

/**
 * True when the element's name contains a risky word as a whole word ("Delete account", "Sign out", "Place order").
 * Names are compared in lower case with punctuation, accents and invisible characters removed, so "SIGN-OUT" and
 * "Del​ete" are caught too. A check on the real name, in code, never on what a plan or a model says.
 */
export function isRiskyName(name: string): boolean {
  const tokens = tokensOf(name);
  if (tokens.length === 0) return false;
  return PHRASES.some((phrase) => {
    for (let at = 0; at + phrase.length <= tokens.length; at += 1) {
      if (phrase.every((word, i) => tokenIs(tokens[at + i]!, word))) return true;
    }
    return false;
  });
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
