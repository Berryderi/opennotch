// Keeps the user's paths out of gaze mode's pill and log: shared by main's gaze controller, the overlay
// window and the keyword worker's handle. Pure (node:path only).
import path from "node:path";

/** Errors reach the pill and the log; this keeps a runaway message (the page is untrusted) to a line. */
const MAX_ERROR_CHARS = 300;
/**
 * Only this much of an error is scrubbed: the page's text is untrusted and unbounded. A few times the
 * output, so that paths shrinking to a placeholder still leave a full line.
 */
const MAX_INPUT_CHARS = 4 * MAX_ERROR_CHARS;
const ITEM_PLACEHOLDER = "<item>";
const PROFILE_PLACEHOLDER = "<profile>";
/** A letter, digit or underscore next to a file name means it is part of a longer word, not the name. */
const WORD_CHAR = "[\\p{L}\\p{N}_]";

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Replaces `needle` everywhere, ignoring case (Windows paths are case-insensitive); `token`: only where it stands alone. */
function replaceAll(text: string, needle: string, placeholder: string, token = false): string {
  if (needle === "") return text;
  const body = escapeRegExp(needle);
  const pattern = token ? `(?<!${WORD_CHAR})${body}(?!${WORD_CHAR})` : body;
  return text.replace(new RegExp(pattern, "giu"), placeholder);
}

/** A reply for the phone: the profile folder hidden and nothing cut, so a list keeps its ending. */
export const scrubReply = (text: string, profileDir: string): string => replaceAll(text, profileDir, PROFILE_PLACEHOLDER);

/**
 * An error safe for the pill and the log: the item's path, its file name (as a whole word: a short
 * name such as "a" must not eat every "a") and the profile folder replaced (shell.openPath and spawn
 * errors can quote them), and capped in length.
 */
export function scrubError(error: string, itemPath: string, profileDir: string): string {
  const cut = error.length > MAX_INPUT_CHARS;
  let out = replaceAll(error.slice(0, MAX_INPUT_CHARS), itemPath, ITEM_PLACEHOLDER);
  out = replaceAll(out, path.win32.basename(itemPath), ITEM_PLACEHOLDER, true);
  out = replaceAll(out, profileDir, PROFILE_PLACEHOLDER);
  // A path the cap cut in two no longer matches, so its first part is still there, at the very end:
  // drop as much as could be left of the longest one.
  if (cut) out = out.slice(0, Math.max(0, out.length - Math.max(itemPath.length, profileDir.length)));
  return out.slice(0, MAX_ERROR_CHARS);
}
