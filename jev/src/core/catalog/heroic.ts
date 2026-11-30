import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Logger } from "../log";
import type { Entry } from "../types";
import { cleanName } from "./epic";

const LEGENDARY_INSTALLED = ["heroic", "legendaryConfig", "legendary", "installed.json"];

/** Heroic (Epic games on Linux) keeps its installed list here; the second path is the Flatpak build. */
export function heroicInstalledFiles(env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): string[] {
  const configHome = env.XDG_CONFIG_HOME || path.posix.join(home, ".config");
  return [
    path.posix.join(configHome, ...LEGENDARY_INSTALLED),
    path.posix.join(home, ".var", "app", "com.heroicgameslauncher.hgl", "config", ...LEGENDARY_INSTALLED),
  ];
}

interface InstalledGame {
  app_name?: string;
  title?: string;
  is_dlc?: boolean;
}

/** Launch link format from Heroic's src/backend/protocol.ts (checked 2026-09-23). */
export function parseHeroicInstalled(json: string): Entry[] {
  const games = JSON.parse(json.replace(/^﻿/, "")) as Record<string, InstalledGame>;
  return Object.entries(games).flatMap(([key, game]): Entry[] => {
    if (!game.title || game.is_dlc) return [];
    const app = game.app_name ?? key;
    return [
      {
        id: `heroic:${app}`,
        kind: "game",
        label: cleanName(game.title),
        launch: { type: "uri", uri: `heroic://launch?appName=${encodeURIComponent(app)}&runner=legendary` },
      },
    ];
  });
}

export async function readHeroicGames(log: Logger, files: string[]): Promise<Entry[]> {
  const byId = new Map<string, Entry>();
  for (const file of files) {
    let raw: string;
    try {
      raw = await readFile(file, "utf8");
    } catch {
      continue; // This Heroic install (native or Flatpak) isn't present.
    }
    try {
      for (const e of parseHeroicInstalled(raw)) if (!byId.has(e.id)) byId.set(e.id, e);
    } catch (err) {
      log.warn("heroic_list_unreadable", { file, error: String(err) });
    }
  }
  return [...byId.values()];
}
