import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Logger } from "./log";
import type { Entry } from "./types";

export interface Website {
  name: string;
  url: string;
  defaultProfile?: string;
}

export interface Folder {
  name: string;
  path: string;
}

export interface Config {
  hotkey: string;
  /** Chrome profile directory → nicknames; the first nickname becomes the label. */
  chromeProfiles: Record<string, string[]>;
  /** Profiles offered when a website names no profile and has no default. */
  personalProfiles: string[];
  websites: Website[];
  folders: Folder[];
  /** Phrase → entry labels or ids; one phrase can open several things. */
  aliases: Record<string, string[]>;
  /** Spending caps for Jev calls, in US$; past either one the launcher uses local matching. */
  jevDailyCapUsd: number;
  jevMonthlyCapUsd: number;
}

export const DEFAULT_CONFIG: Config = {
  hotkey: "Control+Alt+Space",
  chromeProfiles: {
    "Profile 5": ["school"],
    "Profile 14": ["lee"],
    "Profile 2": ["mango"],
    "Profile 6": ["mango 2"],
    "Profile 12": ["andrei main"],
  },
  personalProfiles: ["Profile 14", "Profile 2", "Profile 6", "Profile 12"],
  websites: [
    { name: "YouTube", url: "https://www.youtube.com" },
    { name: "Gmail", url: "https://mail.google.com" },
    { name: "Google Classroom", url: "https://classroom.google.com", defaultProfile: "Profile 5" },
    { name: "Google Drive", url: "https://drive.google.com" },
    { name: "Google Docs", url: "https://docs.google.com" },
    { name: "claude.ai", url: "https://claude.ai" },
  ],
  // shell: names follow OneDrive redirection, which %USERPROFILE% paths do not.
  folders: [
    { name: "Downloads", path: "shell:Downloads" },
    { name: "Documents", path: "shell:Personal" },
    { name: "Desktop", path: "shell:Desktop" },
    { name: "projects", path: "D:\\dev\\projects" },
  ],
  aliases: {},
  // ~4× heavy daily use (20 launches × a few previews × ~$0.0004); stops a runaway loop within a day.
  jevDailyCapUsd: 0.1,
  jevMonthlyCapUsd: 2,
};

export function appDataDir(): string {
  const roaming = process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming");
  return path.join(roaming, "jev-launcher");
}

export interface LoadedConfig {
  config: Config;
  created: boolean;
  file: string;
}

export function loadConfig(dir: string, log: Logger): LoadedConfig {
  const file = path.join(dir, "config.json");
  if (!existsSync(file)) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, JSON.stringify(DEFAULT_CONFIG, null, 2));
    return { config: structuredClone(DEFAULT_CONFIG), created: true, file };
  }
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, "")) as Partial<Config>;
    return { config: { ...structuredClone(DEFAULT_CONFIG), ...parsed }, created: false, file };
  } catch (err) {
    // A typo in the user's file must not wipe it: run on defaults and say so.
    log.error("config_invalid", { file, error: String(err) });
    return { config: structuredClone(DEFAULT_CONFIG), created: false, file };
  }
}

export function expandEnv(p: string): string {
  return p.replace(/%([^%]+)%/g, (match, name: string) => process.env[name] ?? match);
}

const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

export function websiteEntries(websites: Website[], log: Logger): Entry[] {
  return websites.flatMap((w): Entry[] => {
    if (!/^https?:\/\//i.test(w.url)) {
      log.warn("website_skipped", { name: w.name, reason: "url must start with http:// or https://" });
      return [];
    }
    return [
      {
        id: `web:${slug(w.name)}`,
        kind: "website",
        label: `Website: ${w.name}`,
        launch: { type: "website", url: w.url, defaultProfile: w.defaultProfile },
      },
    ];
  });
}

export function folderEntries(folders: Folder[]): Entry[] {
  return folders.map((f): Entry => ({
    id: `folder:${slug(f.name)}`,
    kind: "folder",
    label: `Folder: ${f.name}`,
    launch: { type: "folder", path: f.path },
  }));
}
