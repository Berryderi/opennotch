// The questions before a click or a key: each says what would be pressed and where. The names are screen text, set by
// web pages and apps, so they are made one plain line that can't close its own quotes or pass for another question.
// Pure: no node or electron.
import { appLabelOf } from "../agent/describe";
import { ENTER_FREE, isBrowser } from "../agent/sends";
import type { FocusReply, WindowInfo } from "./helper";
import { isRiskyName } from "./safety";
import type { KeyChord } from "./steps";

export const MAX_ASK_NAME = 60;

const CLICK_TAIL = ". Say confirm to click it, or stop";
const KEY_TAIL = ". Say confirm, or stop";
const KEY_NAMES: Partial<Record<KeyChord, string>> = { enter: "Enter", "ctrl+enter": "Ctrl+Enter", space: "Space", delete: "Delete" };

/** `cut`: the name was shortened, here or already by the helper. */
function shownName(name: string, alreadyCut: boolean): { quoted: string; cut: boolean } {
  const plain = name
    .replace(/[\p{Cc}\s]+/gu, " ")
    .replace(/\p{Cf}/gu, "") // direction overrides, zero-width and other characters that don't show
    .replace(/[“”„‟«»"]/g, "'")
    .trim();
  if (plain === "") return { quoted: "", cut: false };
  const letters = Array.from(plain);
  const tooLong = letters.length > MAX_ASK_NAME;
  const shown = tooLong ? `${letters.slice(0, MAX_ASK_NAME - 1).join("").trimEnd()}…` : plain;
  const cut = tooLong || alreadyCut;
  return { quoted: `“${shown}”${cut ? " (name cut)" : ""}`, cut };
}

const where = (win: WindowInfo | null): string => (win ? `in ${appLabelOf(win)}` : "with no window in front");

export function clickAsk(name: string, win: WindowInfo | null, flags: { nameCut?: boolean; unread?: boolean } = {}): string {
  const what = shownName(name, flags.nameCut === true).quoted || "something with no name";
  return `Click ${what} ${where(win)}${flags.unread ? ", where I couldn't read everything" : ""}${CLICK_TAIL}`;
}

/** Apps where a key can't press a button the owner should hear about first: a text editor or the calculator. */
const listed = (win: WindowInfo | null): boolean => win !== null && !isBrowser(win) && ENTER_FREE.has(win.process.trim().toLowerCase().replace(/\.exe$/, ""));

/**
 * The question before Enter, Space or Delete, or null when it may go ahead. Enter and Space press what has the
 * keyboard: ask when its name is risky or cut. Delete removes what is selected: ask outside text fields and editors.
 */
export function keyAsk(keys: KeyChord, focus: FocusReply, win: WindowInfo | null): string | null {
  const key = KEY_NAMES[keys];
  if (key === undefined) return null;
  if (!focus.ok) return listed(win) ? null : `Press ${key} ${where(win)}: I couldn't check what it would press${KEY_TAIL}`;
  if (keys === "space" && focus.editable) return null;
  // A whole page with the keyboard is named by its title, which is not something a key presses.
  const name = focus.page ? "" : focus.name;
  const named = shownName(name, !focus.page && focus.cut).quoted;
  if (keys === "delete") {
    if (focus.editable || listed(win)) return null;
    return named
      ? `Press ${key} on ${named} ${where(win)}: this may delete it${KEY_TAIL}`
      : `Press ${key} ${where(win)}: this may delete what is selected${KEY_TAIL}`;
  }
  if (focus.page || !(focus.cut || isRiskyName(name))) return null;
  return `Press ${key} on ${named || "something with no readable name"} ${where(win)}${KEY_TAIL}`;
}
