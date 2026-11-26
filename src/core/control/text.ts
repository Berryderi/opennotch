// Text helpers for spoken commands: normalising what the recogniser wrote, number words, filler words, and the rule
// that typed text must be the user's own words (guardrail 4). Pure: no node, electron or DOM imports.

/** Punctuation that stays when it sits between two letters or digits: "github.com", "don't", "10:30", "a-b". */
const INNER_PUNCTUATION: ReadonlySet<string> = new Set([".", "'", "-", "_", "@", "/", ":"]);

const ALNUM = /[\p{L}\p{N}]/u;

/**
 * Lowercases, turns punctuation into spaces (keeping the inner kind in words like "github.com"), and collapses spaces.
 * "Open Chrome on screen 2." -> "open chrome on screen 2".
 */
export function normalise(text: string): string {
  const chars = Array.from(text.toLowerCase().replace(/[‘’]/g, "'"));
  let out = "";
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i]!;
    if (ALNUM.test(ch)) {
      out += ch;
    } else if (INNER_PUNCTUATION.has(ch) && i > 0 && i < chars.length - 1 && ALNUM.test(chars[i - 1]!) && ALNUM.test(chars[i + 1]!)) {
      out += ch;
    } else {
      out += " ";
    }
  }
  return out.replace(/\s+/g, " ").trim();
}

// ---------- number words ----------

const UNITS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  // Recognisers write "to"/"too" for "two" and "won" for "one"; this is only called where a number is expected.
  to: 2, too: 2, won: 1,
};
const TEENS: Record<string, number> = {
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19,
};
const TENS: Record<string, number> = {
  twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};

/** Largest value `numberFromWords` returns (the badge numbers go to 99, the `clickNumber` step to 999). */
const NUMBER_WORDS_MAX = 999;

/** The value of 1-2 tokens below one hundred ("twenty one", "fifteen", "seven"); null if they are not that. */
function belowHundred(tokens: string[]): number | null {
  if (tokens.length === 1) {
    const t = tokens[0]!;
    return UNITS[t] ?? TEENS[t] ?? TENS[t] ?? null;
  }
  if (tokens.length === 2) {
    const tens = TENS[tokens[0]!];
    const unit = UNITS[tokens[1]!];
    return tens !== undefined && unit !== undefined ? tens + unit : null;
  }
  return null;
}

/**
 * "twenty one" | "twenty-one" | "21" | "one hundred and five" -> a number from 0 to 999, else null. "to" and "too"
 * count as 2, so call this only where a number is expected.
 */
export function numberFromWords(text: string): number | null {
  const norm = normalise(text).replace(/-/g, " ").replace(/\s+/g, " ");
  if (norm === "") return null;
  if (/^\d+$/.test(norm)) {
    const value = Number(norm);
    return value <= NUMBER_WORDS_MAX ? value : null;
  }
  const tokens = norm.split(" ");
  if (tokens.length === 1 && tokens[0] === "zero") return 0;

  let hundreds = 0;
  let rest = tokens;
  const hundredAt = tokens.indexOf("hundred");
  if (hundredAt >= 0) {
    // "a hundred" / "one hundred" ... only a single digit word may come before "hundred".
    if (hundredAt !== 1) return null;
    const lead = tokens[0] === "a" ? 1 : UNITS[tokens[0]!];
    if (lead === undefined) return null;
    hundreds = lead * 100;
    rest = tokens.slice(2);
    if (rest[0] === "and") rest = rest.slice(1);
    if (rest.length === 0) return hundreds;
  }
  const low = belowHundred(rest);
  return low === null ? null : hundreds + low;
}

// ---------- fillers ----------

/** Polite or hesitating words dropped from the edges of a command. Longest first so "can you" wins over "can". */
const EDGE_FILLERS: readonly string[][] = [["could", "you"], ["can", "you"], ["please"], ["hey"], ["okay"], ["um"]];
/** Hesitation sounds that are dropped anywhere. */
const HESITATIONS: ReadonlySet<string> = new Set(["um", "uh"]);

function startsWithAt(words: string[], at: number, filler: readonly string[]): boolean {
  return filler.every((w, i) => words[at + i] === w);
}

/**
 * Removes "please", "can you", "could you", "hey", "okay" from the start and end of a command and "um" anywhere,
 * returning the normalised rest. Only the edges, so a phrase the user asks to be typed keeps its own words.
 */
export function stripFillers(text: string): string {
  let words = normalise(text).split(" ").filter((w) => w.length > 0 && !HESITATIONS.has(w));
  for (let changed = true; changed && words.length > 0; ) {
    changed = false;
    for (const filler of EDGE_FILLERS) {
      if (words.length >= filler.length && startsWithAt(words, 0, filler)) {
        words = words.slice(filler.length);
        changed = true;
        break;
      }
      if (words.length >= filler.length && startsWithAt(words, words.length - filler.length, filler)) {
        words = words.slice(0, words.length - filler.length);
        changed = true;
        break;
      }
    }
  }
  return words.join(" ");
}

// ---------- typed text ----------

/**
 * Guardrail 4: true when every word of `text` (normalised) appears in `utterance` (normalised), in the same order.
 * Empty text is false. The words may be spread out ("type hello and press enter" contains "hello"), so a plan can
 * drop words but never add one the user did not say.
 *
 * The words are compared on a cleaned copy, but what gets typed is `text` itself. So `text` is checked too: no
 * control characters (a line break would press Enter), and every character of it that is not a space must be in
 * what was heard, in order, ignoring case. A plan cannot slip ";", "|" or a line break in beside the user's words.
 */
export function typedTextFromUtterance(text: string, utterance: string): boolean {
  const wanted = normalise(text);
  if (wanted === "") return false;
  const heard = normalise(utterance).split(" ");
  let at = 0;
  for (const word of wanted.split(" ")) {
    while (at < heard.length && heard[at] !== word) at += 1;
    if (at >= heard.length) return false;
    at += 1;
  }
  if (CONTROL_CHARACTER.test(text)) return false;
  const said = utterance.toLowerCase();
  let from = 0;
  for (const character of text.toLowerCase()) {
    if (character === " ") continue;
    const found = said.indexOf(character, from);
    if (found < 0) return false;
    from = found + character.length;
  }
  return true;
}

/** C0 controls, DEL and the C1 controls: none of them is something a person says, and several act as keys. */
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f-\u009f]/;

/** Typed words that stand for text the user did not say ("type my name"): typing them literally is never what was meant. */
const PLACEHOLDERS: ReadonlySet<string> = new Set([
  "my name", "my full name", "my first name", "my last name", "my email", "my email address", "my e mail", "my address",
  "my home address", "my phone number", "my number", "my password", "my username", "my user name", "my birthday",
]);

export function typedPlaceholder(text: string): boolean {
  return PLACEHOLDERS.has(normalise(text).replace(/-/g, " "));
}
