// Opening files and folders by name (through Windows Search, in the control helper). Pure rules, tested on their own.
//
// Apps come only from the launcher's catalog. A file search can open only documents, media, text and folders: a
// program, script or shortcut is never opened this way, whatever it is called.

/** Words that say what kind of thing is meant rather than which one. */
const FILLER = new Set(["my", "the", "a", "an", "file", "files", "document", "documents", "doc", "folder", "folders", "called", "named", "please", "that", "this"]);

/** A file's name is short: more words than this is a request, not a name. */
const MAX_QUERY_WORDS = 4;
const MIN_WORD = 2;
const MAX_WORD = 30;
/** "my essay in word": the last two words name an app, not the file. The file opens with its default app. */
const APP_PREPOSITIONS = new Set(["in", "with", "using"]);
/** At least one word must come before "in/with/using <app>" for it to be dropped. */
const MIN_WORDS_BEFORE_APP = 1;

/** Lower-case letters and digits only: these words go into a Windows Search query. */
export function fileQueryWords(what: string): string[] | null {
  const all = what
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((w) => w !== "");
  const appAt = all.length - 2;
  const named = appAt >= MIN_WORDS_BEFORE_APP && APP_PREPOSITIONS.has(all[appAt]!) ? all.slice(0, appAt) : all;
  const words = named.filter((w) => w.length >= MIN_WORD && w.length <= MAX_WORD && !FILLER.has(w));
  return words.length === 0 || words.length > MAX_QUERY_WORDS ? null : words;
}

/** Whether every word is a whole word of `text`, in any order and case. No words: false. */
export function holdsAll(text: string, words: readonly string[]): boolean {
  const held = new Set(text.toLowerCase().split(/[^\p{L}\p{N}]+/u));
  return words.length > 0 && words.every((w) => held.has(w));
}

/** Whether the file or folder's own name (not the folders above it) holds every spoken word. */
export function nameHoldsAll(path: string, what: string): boolean {
  return holdsAll(path.slice(path.lastIndexOf("\\") + 1), fileQueryWords(what) ?? []);
}

/** A drive or network path rather than a name. What may be opened of it is openablePath's call. */
export const isFullPath = (what: string): boolean => /^(?:[A-Za-z]:[\\/]|\\\\)/.test(what);

/** Types a file search may open with their default app. Macro-enabled Office types are left out on purpose. */
const OPENABLE = new Set([
  "pdf", "doc", "docx", "odt", "rtf", "txt", "md", "csv", "xls", "xlsx", "ods", "ppt", "pptx", "odp",
  "jpg", "jpeg", "png", "gif", "bmp", "webp", "heic",
  "mp3", "wav", "m4a", "flac", "ogg", "aac",
  "mp4", "mkv", "mov", "avi", "webm", "wmv",
]);

/**
 * Whether a path from the index may be opened. A local absolute path only (a network path would make Windows sign in
 * to that server); no "..", no alternate stream; a name ending in a dot or a space is refused because Windows drops
 * them ("x.exe." runs x.exe). Files: the last extension must be on the list.
 */
export function openablePath(path: string, folder: boolean): boolean {
  if (!/^[A-Za-z]:\\/.test(path)) return false;
  if (path.indexOf(":", 2) !== -1) return false;
  if (path.split("\\").some((part) => part === ".." || part === ".")) return false;
  if (/[. ]$/.test(path)) return false;
  if (folder) return true;
  const name = path.slice(path.lastIndexOf("\\") + 1);
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return false;
  return OPENABLE.has(name.slice(dot + 1).toLowerCase());
}

const MAX_LABEL = 60;

/** "English essay.docx (Documents)": the name and the folder it is in, cut to fit the pill. */
export function fileLabel(path: string): string {
  const parts = path.split("\\").filter((p) => p !== "");
  const name = parts.at(-1) ?? path;
  const parent = parts.length > 2 ? parts.at(-2)! : "";
  const full = parent ? `${name} (${parent})` : name;
  return full.length <= MAX_LABEL ? full : `${full.slice(0, MAX_LABEL - 1)}…`;
}
