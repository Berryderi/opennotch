import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { Logger } from "../log";
import type { Entry } from "../types";
import { cleanName } from "./epic";

export const STEAM_ROOT = path.join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Steam");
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

export async function readSteamGames(log: Logger, root = STEAM_ROOT): Promise<Entry[]> {
  let vdf: string;
  try {
    vdf = await readFile(path.join(root, "steamapps", "libraryfolders.vdf"), "utf8");
  } catch {
    return []; // Steam is not installed.
  }
  const out: Entry[] = [];
  for (const library of parseLibraryFolders(vdf)) {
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
        if (entry) out.push(entry);
      } catch (err) {
        log.warn("steam_manifest_unreadable", { file: f, error: String(err) });
      }
    }
  }
  return out;
}
