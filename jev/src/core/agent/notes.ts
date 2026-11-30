// write_note's rules (brief more-tools item 4, 2026-11-25): a safe .txt name from the owner's words, and the dated
// line a note adds. Pure: the glue appends the line inside Documents\Notes, never truncating.
import { folderName } from "./actPaths";

/** A spoken note is a few sentences; more is text from somewhere else. */
export const MAX_NOTE_CHARS = 2000;
/** A note's name before ".txt": long enough for a short title, short enough to read in a list. */
export const MAX_NOTE_NAME = 60;
/** With no title, the note's first words name it. */
const NAME_WORDS = 6;
const TXT = ".txt";
/** Anything but letters, digits, spaces, hyphens and apostrophes becomes a space (dots, slashes, colons, quotes…). */
const NOT_NAME = /[^\p{L}\p{N} '-]+/gu;
// eslint-disable-next-line no-control-regex
const CONTROL_BUT_NEWLINE = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/;

const no = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });

/** Cut at a word to `max` characters. */
function cutAtWord(s: string, max: number): string {
  if (s.length <= max) return s;
  const room = s.slice(0, max + 1);
  const space = room.lastIndexOf(" ");
  return (space > 0 ? room.slice(0, space) : s.slice(0, max)).trim();
}

/** The note's file name: the words, cleaned to a safe name, plus ".txt"; one ".txt" said at the end is kept as it. */
export function noteFileName(words: string): { ok: true; name: string } | { ok: false; reason: string } {
  const bare = words.trim().replace(/\.txt$/i, "");
  const cleaned = cutAtWord(bare.replace(NOT_NAME, " ").replace(/\s+/g, " ").trim(), MAX_NOTE_NAME);
  if (cleaned === "") return no("Give the note a name in plain words.");
  // The same rules as any new name (device names like CON, ends, short names): actPaths decides.
  const rule = folderName(cleaned);
  return rule.ok ? { ok: true, name: `${cleaned}${TXT}` } : no(rule.reason);
}

/** The words that name a note with no title: its first few. */
export function firstWords(text: string): string {
  return text.trim().split(/\s+/).slice(0, NAME_WORDS).join(" ");
}

const two = (n: number): string => String(n).padStart(2, "0");

/** "2026-11-25 22:41  the note" with Windows line breaks, or why the text can't be a note. */
export function noteLine(at: Date, text: string): { ok: true; line: string } | { ok: false; reason: string } {
  const body = text.trim();
  if (body === "") return no("Give the words of the note.");
  if (body.length > MAX_NOTE_CHARS) return no(`A note is at most ${MAX_NOTE_CHARS} characters.`);
  if (CONTROL_BUT_NEWLINE.test(body.replace(/\r\n/g, "\n"))) return no("A note can't hold control characters.");
  const stamp = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`;
  return { ok: true, line: `${stamp}  ${body.replace(/\r?\n/g, "\r\n")}\r\n` };
}
