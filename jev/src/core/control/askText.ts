// The questions before a click or a key: each says what would be pressed and where. The names are screen text, set by
// web pages and apps, so they are made one plain line that can't close its own quotes or pass for another question.
// Pure: no node or electron.
import { appLabelOf } from "../agent/describe";
import { ENTER_FREE, isBrowser } from "../agent/sends";
import type { FocusReply, WindowInfo } from "./helper";
import { MAX_PILL_CHARS } from "./pageProtocol";
import { HIDDEN_CHARS, isRiskyName, riskyWordIn } from "./safety";
import type { KeyChord } from "./steps";

export const MAX_ASK_NAME = 60;

const CLICK_TAIL = ". Say confirm to click it, or stop";
const KEY_TAIL = ". Say confirm, or stop";
const KEY_NAMES: Partial<Record<KeyChord, string>> = { enter: "Enter", "ctrl+enter": "Ctrl+Enter", space: "Space", delete: "Delete" };

/** `cut`: the name was shortened, here or already by the helper. A risky word left out of what shows is named. */
function shownName(name: string, alreadyCut: boolean, max: number): { quoted: string; cut: boolean } {
  const plain = name
    .replace(/[\p{Cc}\s]+/gu, " ")
    .replace(HIDDEN_CHARS, "") // direction overrides, zero-width, fillers: nothing that doesn't show
    .replace(/[“”„‟«»"]/g, "'")
    .trim();
  if (plain === "") return { quoted: "", cut: false };
  const letters = Array.from(plain);
  const tooLong = letters.length > max;
  const shown = tooLong ? `${letters.slice(0, max - 1).join("").trimEnd()}…` : plain;
  const cut = tooLong || alreadyCut;
  const word = riskyWordIn(name);
  const note = word !== null && !isRiskyName(shown) ? `, it says “${word}”` : "";
  return { quoted: `“${shown}”${cut ? ` (name cut${note})` : ""}`, cut };
}

/** The question with as much of the name as lets all of it, tail included, fit the pill: the name gives way. */
function fitted(build: (max: number) => string): string {
  let max = MAX_ASK_NAME;
  let ask = build(max);
  while (ask.length > MAX_PILL_CHARS && max > 1) ask = build((max -= 1));
  return ask;
}

const where = (win: WindowInfo | null): string => (win ? `in ${appLabelOf(win)}` : "with no window in front");

export function clickAsk(name: string, win: WindowInfo | null, flags: { nameCut?: boolean; unread?: boolean } = {}): string {
  return fitted((max) => {
    const what = shownName(name, flags.nameCut === true, max).quoted || "something with no name";
    return `Click ${what} ${where(win)}${flags.unread ? ", where I couldn't read everything" : ""}${CLICK_TAIL}`;
  });
}

/** Apps where a key can't press a button the owner should hear about first: a text editor or the calculator. */
const listed = (win: WindowInfo | null): boolean => win !== null && !isBrowser(win) && ENTER_FREE.has(win.process.trim().toLowerCase().replace(/\.exe$/, ""));

/**
 * The question before Enter, Space or Delete, or null when it may go ahead. Enter and Space press what has the
 * keyboard: ask when its name is risky or cut, or when it can't be told what it is. Delete removes what is selected:
 * ask outside text fields and editors. `own`: the owner's own spoken key, not a plan's or the agent's.
 */
export function keyAsk(keys: KeyChord, focus: FocusReply, win: WindowInfo | null, own: boolean): string | null {
  const key = KEY_NAMES[keys];
  if (key === undefined) return null;
  if (!focus.ok) return `Press ${key} ${where(win)}: I couldn't check what it would press${KEY_TAIL}`;
  if (keys === "space" && focus.editable) return null;
  // A whole page with the keyboard is named by its title, which is not something a key presses.
  const name = focus.page ? "" : focus.name;
  const named = (max: number): string => shownName(name, !focus.page && focus.cut, max).quoted;
  if (keys === "delete") {
    if (focus.editable || listed(win)) return null;
    return fitted((max) => (named(max)
      ? `Press ${key} on ${named(max)} ${where(win)}: this may delete it${KEY_TAIL}`
      : `Press ${key} ${where(win)}: this may delete what is selected${KEY_TAIL}`));
  }
  const press = fitted((max) => `Press ${key} on ${named(max) || "something with no readable name"} ${where(win)}${KEY_TAIL}`);
  // A whole page with the keyboard in a browser says nothing about what the key would press.
  if (focus.page && win !== null && isBrowser(win)) return own ? null : press;
  if (focus.page && focus.name.trim() !== "") return null;
  if (!named(MAX_ASK_NAME) && !focus.editable && !listed(win)) return press;
  return focus.cut || isRiskyName(name) ? press : null;
}
