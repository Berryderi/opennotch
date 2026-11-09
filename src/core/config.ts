import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Logger } from "./log";
import { currentPlatform, type Platform } from "./platform";
import type { Entry } from "./types";

/** Which gaze mode Ctrl+Alt+G starts: the pointer follows the head (cursor), or v1's desktop-icon highlight (icons). */
export type GazeModeSetting = "cursor" | "icons";
const GAZE_MODES: readonly string[] = ["cursor", "icons"] satisfies GazeModeSetting[];

/**
 * How long each gaze mode stays on without a voice command when the user hasn't set gazeIdleMs (the user's decision,
 * 2026-09-29): icon mode keeps v1's 30 s; cursor mode needs time to read between clicks.
 */
export const GAZE_IDLE_DEFAULT_MS: Record<GazeModeSetting, number> = { icons: 30_000, cursor: 120_000 };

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
  /** Turns gaze mode on and off (Windows only). */
  gazeHotkey: string;
  /** Gaze turns itself off after this long without a voice command. Absent: the mode's own default (gazeIdleMs()). */
  gazeIdleMs?: number;
  /** "cursor": the pointer follows the head in any app. "icons": v1's desktop-icon highlight. */
  gazeMode: GazeModeSetting;
  /** Chrome profile folder or display name → nicknames; the first nickname becomes the label. */
  chromeProfiles: Record<string, string[]>;
  /** Profiles (folder, display name or nickname) offered when a website names none; empty = all. */
  personalProfiles: string[];
  websites: Website[];
  folders: Folder[];
  /** Phrase → entry labels or ids; one phrase can open several things. */
  aliases: Record<string, string[]>;
}

/**
 * What a fresh install starts with. Nothing personal: the catalog comes from what is installed on the
 * device, and per-user choices (profile nicknames, extra folders, presets) go in the user's config.
 */
export function defaultConfig(platform: Platform, home: string = os.homedir(), userDirs: Record<string, string> = {}): Config {
  return {
    hotkey: "Control+Alt+Space",
    gazeHotkey: "Control+Alt+G",
    gazeMode: "cursor",
    chromeProfiles: {},
    personalProfiles: [],
    websites: [
      { name: "YouTube", url: "https://www.youtube.com" },
      { name: "Gmail", url: "https://mail.google.com" },
      { name: "Google Classroom", url: "https://classroom.google.com" },
      { name: "Google Drive", url: "https://drive.google.com" },
      { name: "Google Docs", url: "https://docs.google.com" },
      { name: "claude.ai", url: "https://claude.ai" },
    ],
    folders: defaultFolders(platform, home, userDirs),
    aliases: {},
  };
}

function defaultFolders(platform: Platform, home: string, userDirs: Record<string, string>): Folder[] {
  if (platform === "win32") {
    // shell: names follow OneDrive redirection, which %USERPROFILE% paths do not.
    return [
      { name: "Downloads", path: "shell:Downloads" },
      { name: "Documents", path: "shell:Personal" },
      { name: "Desktop", path: "shell:Desktop" },
    ];
  }
  const dir = (key: string, fallback: string) => userDirs[key] ?? path.posix.join(home, fallback);
  return [
    { name: "Downloads", path: dir("DOWNLOAD", "Downloads") },
    { name: "Documents", path: dir("DOCUMENTS", "Documents") },
    { name: "Desktop", path: dir("DESKTOP", "Desktop") },
  ];
}

/** Parses `~/.config/user-dirs.dirs` (`XDG_DOWNLOAD_DIR="$HOME/Downloads"`) — folder names are localised. */
export function parseUserDirs(content: string, home: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of content.matchAll(/^XDG_([A-Z]+)_DIR="([^"]*)"/gm)) out[m[1]!] = m[2]!.replace(/^\$HOME/, home);
  return out;
}

function configHome(env: NodeJS.ProcessEnv, home: string): string {
  return env.XDG_CONFIG_HOME || path.posix.join(home, ".config");
}

function readUserDirs(env: NodeJS.ProcessEnv, home: string): Record<string, string> {
  try {
    return parseUserDirs(readFileSync(path.posix.join(configHome(env, home), "user-dirs.dirs"), "utf8"), home);
  } catch {
    return {}; // No user-dirs file: the English defaults apply.
  }
}

export function appDataDir(platform: Platform = currentPlatform(), env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): string {
  if (platform === "win32") return path.win32.join(env.APPDATA ?? path.win32.join(home, "AppData", "Roaming"), "jev-launcher");
  return path.posix.join(configHome(env, home), "jev-launcher");
}

export interface LoadedConfig {
  config: Config;
  created: boolean;
  file: string;
}

/**
 * The gaze keys are read by code that trusts their type: a non-string hotkey makes Electron's
 * globalShortcut throw, and a non-positive or non-number idle time turns gaze mode off after one tick;
 * and an unknown gazeMode would start neither mode.
 */
function withValidGazeKeys(config: Config, defaults: Config, log: Logger): Config {
  const out = { ...config };
  if (typeof out.gazeHotkey !== "string") {
    log.warn("config_value_invalid", { key: "gazeHotkey" });
    out.gazeHotkey = defaults.gazeHotkey;
  }
  // Absent is fine (each mode has its own default); present must be a positive, finite number of milliseconds.
  if (out.gazeIdleMs !== undefined && (typeof out.gazeIdleMs !== "number" || !Number.isFinite(out.gazeIdleMs) || out.gazeIdleMs <= 0)) {
    log.warn("config_value_invalid", { key: "gazeIdleMs" });
    delete out.gazeIdleMs;
  }
  if (typeof out.gazeMode !== "string" || !GAZE_MODES.includes(out.gazeMode)) {
    log.warn("config_value_invalid", { key: "gazeMode" });
    out.gazeMode = defaults.gazeMode;
  }
  return out;
}

/** The idle time for the configured mode: the user's own gazeIdleMs if set, else that mode's default. */
export function gazeIdleMs(config: Config): number {
  return config.gazeIdleMs ?? GAZE_IDLE_DEFAULT_MS[config.gazeMode];
}

export function loadConfig(dir: string, log: Logger, platform: Platform = currentPlatform()): LoadedConfig {
  const home = os.homedir();
  const defaults = defaultConfig(platform, home, platform === "linux" ? readUserDirs(process.env, home) : {});
  const file = path.join(dir, "config.json");
  if (!existsSync(file)) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, JSON.stringify(defaults, null, 2));
    return { config: defaults, created: true, file };
  }
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, "")) as Partial<Config>;
    return { config: withValidGazeKeys({ ...defaults, ...parsed }, defaults, log), created: false, file };
  } catch (err) {
    // A typo in the user's file must not wipe it: run on defaults and say so.
    log.error("config_invalid", { file, error: String(err) });
    return { config: defaults, created: false, file };
  }
}

/** Expands `%VAR%` (Windows), `$VAR` / `${VAR}` and a leading `~` (Linux). */
export function expandEnv(p: string, env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): string {
  return p
    .replace(/%([^%]+)%/g, (match, name: string) => env[name] ?? match)
    .replace(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g, (match, name: string) => env[name] ?? match)
    .replace(/^~(?=$|[\\/])/, home);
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
