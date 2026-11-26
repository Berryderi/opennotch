// Which open window a spoken name means ("notepad", "the calculator app", "my english essay"): every spoken word must
// be a whole word of the window's app name or title. Whole words, not substrings, so "word" is Word and not a Chrome
// tab called "Passwords". Pure: no node, electron or DOM imports. Titles are screen text: never logged.
import { isBrowser } from "../agent/sends";
import type { WindowInfo } from "./helper";
import { normalise } from "./text";

/** Words that say what kind of thing is meant, not which one: "open the calculator app". */
const GENERIC: ReadonlySet<string> = new Set(["the", "my", "a", "an", "app", "application", "program", "window", "file", "document", "folder", "please"]);
/** Separators inside one written word: "notes.txt" also answers to "notes". */
const WORD_PARTS = /[._\-/:@']/;

function nameWords(text: string): string[] {
  return normalise(text)
    .split(" ")
    .filter((word) => word !== "" && !GENERIC.has(word));
}

function wordsOf(text: string): Set<string> {
  const out = new Set<string>();
  for (const token of normalise(text).split(" ")) {
    if (token === "") continue;
    out.add(token);
    for (const part of token.split(WORD_PARTS)) if (part !== "") out.add(part);
  }
  return out;
}

/**
 * The windows `name` points at, front to back: those whose app name holds every word (after the generic words);
 * only when there are none, those whose app name and title together do. A browser window never counts by its title:
 * any web page sets its own tab title, so a page called "Notepad" must not get the text meant for Notepad.
 */
export function windowsNamed(wins: readonly WindowInfo[], name: string): WindowInfo[] {
  const wanted = nameWords(name);
  if (wanted.length === 0) return [];
  const holds = (have: Set<string>): boolean => wanted.every((word) => have.has(word));
  const byApp = wins.filter((win) => holds(wordsOf(win.process)));
  if (byApp.length > 0) return byApp;
  return wins.filter((win) => !isBrowser(win) && holds(wordsOf(`${win.process} ${win.title}`)));
}

/**
 * The open window an "open <name>" should bring to the front instead of launching again: the front window if it
 * matches, else the front-most match. Never an administrator window (it can't be focused from here; launching is
 * the old behaviour). Null when nothing matches.
 */
export function runningWindow(wins: readonly WindowInfo[], name: string): WindowInfo | null {
  const matches = windowsNamed(wins, name).filter((win) => !win.elevated);
  return matches.find((win) => win.foreground) ?? matches[0] ?? null;
}
