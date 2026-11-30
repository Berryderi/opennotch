// Which paths the PC agent's file tools may touch (list_folder, make_folder, delete_to_recycle_bin, move_file): only
// inside the user's own Desktop, Documents, Downloads, Pictures, Music and Videos folders, written out in full. Pure
// string rules here; the glue then checks the disk (no link or junction anywhere below the folder, the real path is
// the path given). A reason never repeats the path: it is worded for the model, which already has it.

export const USER_FOLDER_NAMES = ["desktop", "documents", "downloads", "pictures", "music", "videos"] as const;
export type UserFolderName = (typeof USER_FOLDER_NAMES)[number];
/** Where each of the user's folders really is (Windows can move them, into OneDrive for one). */
export type UserFolders = Readonly<Record<UserFolderName, string>>;

/** A path that passed the rules: as given (backslashes, no trailing one), its folder, and the parts below that. */
export interface InsidePath {
  path: string;
  root: string;
  folder: UserFolderName;
  parts: string[];
}

/** As long as the file search's paths (MAX_PATH_CHARS in the helper). */
export const MAX_AGENT_PATH = 400;
/** A new folder's name: as long as a step's name. */
export const MAX_FOLDER_NAME = 120;

const FOLDER_WORDS: Record<UserFolderName, string> = { desktop: "Desktop", documents: "Documents", downloads: "Downloads", pictures: "Pictures", music: "Music", videos: "Videos" };
const OUTSIDE = "Only paths inside your Desktop, Documents, Downloads, Pictures, Music or Videos folders.";
const FULL_PATH = "Give the full path, starting with the drive, like C:\\Users\\you\\Documents\\notes.txt.";

// eslint-disable-next-line no-control-regex
const BAD_CHARS = /[\u0000-\u001f\u007f-\u009f<>"|]/;
/** Windows' 8.3 short names ("PROGRA~1"): the real long name must be used, so the folder rules see it. */
const SHORT_NAME = /~\d/;
/** Device names Windows treats specially in any folder, with or without an extension. */
const DEVICE_NAME = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;

type Check = { ok: true } | { ok: false; reason: string };
const no = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });

/** The rules every part of a path, and every new name, must pass. */
function partRule(part: string): Check {
  if (part === "") return no("A path can't have an empty part (two backslashes in a row).");
  if (part === "." || part === "..") return no('No "." or ".." in paths: give the full path.');
  if (/[. ]$/.test(part)) return no("A name can't end with a dot or a space.");
  if (SHORT_NAME.test(part)) return no("Short 8.3 names (like PROGRA~1) are not accepted: use the full name.");
  if (DEVICE_NAME.test(part)) return no("CON, NUL, COM1 and the like are not file names.");
  if (part.toLowerCase() === "appdata") return no("AppData is off limits: it holds app settings, not the user's files.");
  return { ok: true };
}

/** Backslashes only, no trailing one (except a drive root's). */
function tidy(p: string): string {
  const back = p.trim().replace(/\//g, "\\");
  return back.length > 3 && back.endsWith("\\") ? back.slice(0, -1) : back;
}

/**
 * Whether `raw` is a path inside one of the user's folders, by the string alone. `root: "allow"` also accepts the
 * folder itself (to list it or make a folder in it); delete and move never do.
 */
export function userPath(raw: unknown, folders: UserFolders, opts: { root?: "allow" | "refuse" } = {}): { ok: true; at: InsidePath } | { ok: false; reason: string } {
  if (typeof raw !== "string" || raw.trim() === "") return no(FULL_PATH);
  const p = tidy(raw);
  if (p.length > MAX_AGENT_PATH) return no("That path is too long.");
  if (p.startsWith("\\\\")) return no("Network and device paths are not allowed: only this PC's own drives.");
  if (BAD_CHARS.test(p)) return no('Paths can\'t hold < > " | or control characters.');
  if (/[*?]/.test(p)) return no("No wildcards (* or ?): name one file or folder.");
  if (!/^[A-Za-z]:\\/.test(p)) return no(FULL_PATH);
  if (p.indexOf(":", 2) !== -1) return no("Paths can't hold a colon after the drive.");
  const all = p.length === 3 ? [] : p.slice(3).split("\\");
  for (const part of all) {
    const rule = partRule(part);
    if (!rule.ok) return rule;
  }
  // The longest folder that holds the path, by whole parts.
  const lower = p.toLowerCase();
  let best: { folder: UserFolderName; root: string } | null = null;
  for (const folder of USER_FOLDER_NAMES) {
    const root = tidy(folders[folder]);
    const r = root.toLowerCase();
    if ((lower === r || lower.startsWith(`${r}\\`)) && (!best || root.length > best.root.length)) best = { folder, root };
  }
  if (!best) return no(OUTSIDE);
  // The parts below the folder, counted in whole parts (lower-casing can change a string's length), and the path
  // rebuilt from the folder as Windows gave it: the path acted on is the path checked, whatever the case folding
  // matched (the Kelvin sign lower-cases to "k").
  const rootParts = best.root.length === 3 ? 0 : best.root.slice(3).split("\\").length;
  const parts = all.slice(rootParts);
  if (parts.length === 0 && opts.root !== "allow") return no(`That is your ${FOLDER_WORDS[best.folder]} folder itself: name something inside it.`);
  return { ok: true, at: { path: [best.root, ...parts].join("\\"), root: best.root, folder: best.folder, parts } };
}

/** A new file or folder name: one part, no path, the same rules as any part of a path. */
export function folderName(raw: unknown): { ok: true; name: string } | { ok: false; reason: string } {
  if (typeof raw !== "string") return no("Give a name for the new folder.");
  const name = raw.trim();
  if (name === "" || name.length > MAX_FOLDER_NAME) return no(`A folder name is 1 to ${MAX_FOLDER_NAME} characters.`);
  if (/[\\/:]/.test(name)) return no("Give a name only, not a path.");
  if (BAD_CHARS.test(name)) return no('Names can\'t hold < > " | or control characters.');
  if (/[*?]/.test(name)) return no("Names can't hold * or ?.");
  const rule = partRule(name);
  return rule.ok ? { ok: true, name } : rule;
}

/** True when `p` is `parent` or below it, by whole parts, whatever the case. */
export function insideOrSame(p: string, parent: string): boolean {
  const a = p.toLowerCase();
  const b = parent.toLowerCase();
  return a === b || a.startsWith(`${b}\\`);
}

/** "Documents" for "documents". */
export function folderWord(folder: UserFolderName): string {
  return FOLDER_WORDS[folder];
}
