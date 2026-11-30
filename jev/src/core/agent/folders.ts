// The pure part of list_folder and make_folder (phase 3a): which folders may be listed, what a new folder may be
// called, and how a listing is worded for the model. The glue that asks Windows belongs to src/control (agent-hands).
// Names read from a folder are text for the model only: never logged.
import { openablePath } from "../control/files";

/** The user folders both tools know by name; the app maps each to the real path (Known Folders, OneDrive moves). */
export const KNOWN_FOLDERS = ["desktop", "downloads", "documents", "pictures", "music", "videos"] as const;
export type KnownFolder = (typeof KNOWN_FOLDERS)[number];

/** Items listed by name; the rest are counted. */
export const MAX_FOLDER_ITEMS = 40;
/** Longest new folder name: well under Windows' path limits, longer than anything said aloud. */
export const MAX_FOLDER_NAME = 100;
const MAX_ITEM_NAME = 120;

export function knownFolder(word: string): KnownFolder | null {
  const w = word.trim().toLowerCase().replace(/^my\s+/, "");
  return (KNOWN_FOLDERS as readonly string[]).includes(w) ? (w as KnownFolder) : null;
}

/**
 * What list_folder may list: a known folder by name, or a full local folder path (as find_files gives) under the
 * same rules as opening one: no network path, "..", alternate stream or trailing dot or space, and never AppData.
 */
export function listTarget(folder: string): { ok: true; known: KnownFolder } | { ok: true; path: string } | { ok: false; reason: string } {
  const known = knownFolder(folder);
  if (known) return { ok: true, known };
  const path = folder.trim();
  // Only the one spelling find_files gives: backslashes, long names. A "/" or an 8.3 short name ("APPDAT~1") is another
  // spelling of a folder, so it could walk around the AppData rule; the runner also lists only the real resolved path.
  // Windows also drops a dot or space at the end of any part ("appdata." is AppData).
  if (!openablePath(path, true) || path.includes("/") || /~\d/.test(path) || /[. ]\\/.test(path)) {
    return { ok: false, reason: `Give one of ${KNOWN_FOLDERS.join(", ")}, or a full folder path from find_files.` };
  }
  if (path.split("\\").some((part) => part.toLowerCase() === "appdata")) return { ok: false, reason: "Folders inside AppData are not listed." };
  return { ok: true, path };
}

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
// eslint-disable-next-line no-control-regex
const BAD_CHARS = /[<>:"/\\|?*\u0000-\u001f\u007f]/;

/** Null when `name` is a plain new-folder name Windows takes as it is, else the reason (worded for the model). */
export function folderNameProblem(name: string): string | null {
  if (name.trim() === "") return "Give the new folder a name.";
  if (name.length > MAX_FOLDER_NAME) return `A folder name is at most ${MAX_FOLDER_NAME} characters.`;
  if (BAD_CHARS.test(name)) return 'A folder name can\'t hold \\ / : * ? " < > | or line breaks.';
  if (name === "." || name === ".." || /[. ]$/.test(name)) return "A folder name can't end with a dot or a space.";
  if (RESERVED.test(name.trim())) return "That name is reserved by Windows.";
  return null;
}

export interface FolderItem {
  name: string;
  folder: boolean;
  /** Sortable date or time (ISO). */
  modified: string;
}

/**
 * Names only, newest first, folders marked: what the model needs to pick a file, and nothing inside them. `path` is
 * the folder's real full path, said in the header so the model can hand delete or move a full path (run B: it
 * guessed C:\Users\Public\Downloads from a listing that named only "Downloads").
 */
export function formatFolder(path: string, items: readonly FolderItem[]): string {
  if (items.length === 0) return `${path} is empty.`;
  const sorted = [...items].sort((a, b) => b.modified.localeCompare(a.modified));
  const lines = sorted.slice(0, MAX_FOLDER_ITEMS).map((it, i) => {
    // eslint-disable-next-line no-control-regex
    const name = it.name.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim().slice(0, MAX_ITEM_NAME);
    // The first is marked (eval 2026-11-29, f-last-download: "the last thing I downloaded" opened the third item).
    const marks = [...(it.folder ? ["folder"] : []), ...(i === 0 ? ["newest"] : [])];
    return `${name}${marks.length > 0 ? ` (${marks.join(", ")})` : ""}`;
  });
  const more = sorted.length - MAX_FOLDER_ITEMS;
  if (more > 0) lines.push(`… and ${more} more`);
  const head = `${items.length} item${items.length === 1 ? "" : "s"} in ${path} (a file's full path is this folder, a backslash and its name), newest first:`;
  return [head, ...lines].join("\n");
}
