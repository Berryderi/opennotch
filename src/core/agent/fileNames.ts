// New names for copy_file and rename_file (brief more-tools items 5 and 6, 2026-11-25): one plain name under actPaths'
// rules (no separators, no "..", no device names like CON), and the file's type kept. A changed type is how a text file
// becomes one that runs when opened ("invoice.txt" to "invoice.bat"), so only move_file, which always asks, does that.
// Pure.
import { folderName } from "./actPaths";

type Named = { ok: true; name: string } | { ok: false; reason: string };

/** ".docx" for "essay.docx"; "" for "notes" and for ".gitignore" (a leading dot is part of the name). */
export function typeOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot) : "";
}

/** `to` as a name for a copy of `from`: the same type, added when left out. */
export function keptType(from: string, to: string): Named {
  const rule = folderName(to);
  if (!rule.ok) return { ok: false, reason: rule.reason.replace("folder", "file") };
  const was = typeOf(from);
  const now = typeOf(rule.name);
  if (now === "") return { ok: true, name: `${rule.name}${was}` };
  if (now.toLowerCase() !== was.toLowerCase()) {
    return { ok: false, reason: `That would change the file's type from ${was || "none"} to ${now}: give a name only (move_file can change the type, with a confirm).` };
  }
  return { ok: true, name: rule.name };
}

/** rename_file's new name for `from`: a folder takes any plain name; a file keeps its type. */
export function newName(from: string, raw: unknown, isFolder: boolean): Named {
  if (typeof raw !== "string") return { ok: false, reason: "Give the new name." };
  if (!isFolder) return keptType(from, raw);
  const rule = folderName(raw);
  return rule.ok ? { ok: true, name: rule.name } : rule;
}
