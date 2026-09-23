import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { Logger } from "../log";
import type { Entry } from "../types";

export const cleanName = (s: string): string => s.replace(/[®™©]/g, "").replace(/\s+/g, " ").trim();

export const EPIC_MANIFESTS = path.join(process.env.ProgramData ?? "C:\\ProgramData", "Epic", "EpicGamesLauncher", "Data", "Manifests");

interface EpicManifest {
  DisplayName?: string;
  AppName?: string;
  CatalogNamespace?: string;
  CatalogItemId?: string;
  AppCategories?: string[];
  bIsApplication?: boolean;
}

export function parseEpicManifest(json: string): Entry | null {
  const m = JSON.parse(json.replace(/^\uFEFF/, "")) as EpicManifest;
  if (!m.bIsApplication || !m.AppName || !m.DisplayName || !(m.AppCategories ?? []).includes("games")) return null;
  const appRef = m.CatalogNamespace && m.CatalogItemId ? `${m.CatalogNamespace}:${m.CatalogItemId}:${m.AppName}` : m.AppName;
  return {
    id: `epic:${m.AppName}`,
    kind: "game",
    label: cleanName(m.DisplayName),
    launch: { type: "uri", uri: `com.epicgames.launcher://apps/${encodeURIComponent(appRef)}?action=launch&silent=true` },
  };
}

export async function readEpicGames(log: Logger, dir = EPIC_MANIFESTS): Promise<Entry[]> {
  let files: string[];
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith(".item"));
  } catch {
    return []; // Epic is not installed.
  }
  const out: Entry[] = [];
  for (const f of files) {
    try {
      const entry = parseEpicManifest(await readFile(path.join(dir, f), "utf8"));
      if (entry) out.push(entry);
    } catch (err) {
      log.warn("epic_manifest_unreadable", { file: f, error: String(err) });
    }
  }
  return out;
}
