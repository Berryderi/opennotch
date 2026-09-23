import { readdir, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Logger } from "../log";
import type { Entry } from "../types";
import { cleanName } from "./epic";

/**
 * Where Linux apps register themselves, highest precedence first (XDG Base Directory spec), plus the
 * snap and flatpak export folders, which Ubuntu normally but not always lists in XDG_DATA_DIRS.
 */
export function applicationDirs(env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): string[] {
  const dataHome = env.XDG_DATA_HOME || path.posix.join(home, ".local", "share");
  const dataDirs = (env.XDG_DATA_DIRS || "/usr/local/share:/usr/share").split(":").filter(Boolean);
  const extra = ["/var/lib/snapd/desktop", path.posix.join(dataHome, "flatpak", "exports", "share"), "/var/lib/flatpak/exports/share"];
  return [...new Set([dataHome, ...dataDirs, ...extra].map((d) => path.posix.join(d, "applications")))];
}

/** Names of the running desktop ("ubuntu:GNOME" → ["ubuntu", "GNOME"]), for OnlyShowIn/NotShowIn. */
export function currentDesktops(env: NodeJS.ProcessEnv = process.env): string[] {
  return (env.XDG_CURRENT_DESKTOP ?? "").split(":").filter(Boolean);
}

const listOf = (value: string | undefined): string[] => (value ?? "").split(";").filter(Boolean);

export function parseDesktopEntry(content: string, file: string, desktops: string[]): Entry | null {
  const fields: Record<string, string> = {};
  let inMain = false;
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("[")) {
      inMain = line === "[Desktop Entry]";
      continue;
    }
    if (!inMain || !line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    if (!(key in fields)) fields[key] = line.slice(eq + 1).trim();
  }
  if (fields.Type !== "Application" || fields.NoDisplay === "true" || fields.Hidden === "true") return null;
  const onlyShowIn = listOf(fields.OnlyShowIn);
  if (desktops.length > 0 && onlyShowIn.length > 0 && !onlyShowIn.some((d) => desktops.includes(d))) return null;
  if (listOf(fields.NotShowIn).some((d) => desktops.includes(d))) return null;
  const name = fields.Name ? cleanName(fields.Name) : "";
  if (!name) return null;
  return { id: `desktop:${path.basename(file, ".desktop")}`, kind: "app", label: name, launch: { type: "desktopFile", path: file } };
}

export async function readDesktopEntries(log: Logger, dirs: string[], desktops: string[]): Promise<Entry[]> {
  const seen = new Set<string>();
  const out: Entry[] = [];
  for (const dir of dirs) {
    let files: string[];
    try {
      files = (await readdir(dir)).filter((f) => f.endsWith(".desktop")).sort();
    } catch {
      continue; // This folder doesn't exist on this machine.
    }
    for (const f of files) {
      // First folder wins, so a user's own copy (even a Hidden=true one) overrides the system's.
      if (seen.has(f)) continue;
      seen.add(f);
      const file = path.join(dir, f);
      try {
        const e = parseDesktopEntry(await readFile(file, "utf8"), file, desktops);
        if (e) out.push(e);
      } catch (err) {
        log.warn("desktop_entry_unreadable", { file, error: String(err) });
      }
    }
  }
  return out;
}
