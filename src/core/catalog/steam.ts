import { readdir, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Logger } from "../log";
import type { Platform } from "../platform";
import type { Entry } from "../types";
import { cleanName } from "./epic";

/** Where Steam may be installed. On Linux ~/.steam/steam is usually a link to ~/.local/share/Steam. */
export function steamRoots(platform: Platform, env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): string[] {
  if (platform === "win32") return [path.win32.join(env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Steam")];
  return [
    path.posix.join(home, ".steam", "steam"),
    path.posix.join(home, ".local", "share", "Steam"),
    path.posix.join(home, ".var", "app", "com.valvesoftware.Steam", ".local", "share", "Steam"),
  ];
}

const STEAM_JUNK = /redistributable|steamworks|proton|runtime|dedicated server|\bsdk\b|soundtrack/i;

export function parseLibraryFolders(vdf: string): string[] {
  return [...vdf.matchAll(/"path"\s+"([^"]+)"/g)].map((m) => m[1]!.replace(/\\\\/g, "\\"));
}

export function parseAppManifest(acf: string): Entry | null {
  const appid = /"appid"\s+"(\d+)"/.exec(acf)?.[1];
  const name = /"name"\s+"([^"]+)"/.exec(acf)?.[1];
  if (!appid || !name || STEAM_JUNK.test(name)) return null;
  return { id: `steam:${appid}`, kind: "game", label: cleanName(name), launch: { type: "uri", uri: `steam://rungameid/${appid}` } };
}

export async function readSteamGames(log: Logger, roots: string[]): Promise<Entry[]> {
  const libraries = new Set<string>();
  for (const root of roots) {
    try {
      const vdf = await readFile(path.join(root, "steamapps", "libraryfolders.vdf"), "utf8");
      for (const library of parseLibraryFolders(vdf)) libraries.add(library);
    } catch {
      continue; // Steam is not installed here.
    }
  }
  const byId = new Map<string, Entry>();
  for (const library of libraries) {
    const dir = path.join(library, "steamapps");
    let files: string[];
    try {
      files = (await readdir(dir)).filter((f) => /^appmanifest_\d+\.acf$/.test(f));
    } catch (err) {
      log.warn("steam_library_unreadable", { dir, error: String(err) });
      continue;
    }
    for (const f of files) {
      try {
        const entry = parseAppManifest(await readFile(path.join(dir, f), "utf8"));
        if (entry && !byId.has(entry.id)) byId.set(entry.id, entry);
      } catch (err) {
        log.warn("steam_manifest_unreadable", { file: f, error: String(err) });
      }
    }
  }
  return [...byId.values()];
}
