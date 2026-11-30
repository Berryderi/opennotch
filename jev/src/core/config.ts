import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { type CloudModelId, DEFAULT_CLOUD_MODEL, isCloudModel } from "./agent/claudeModels";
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

/** How the user controls the PC: say what they want (voice), or point with the head and say "click it" (head). */
export type ControlModeSetting = "voice" | "head";
const CONTROL_MODES: readonly string[] = ["voice", "head"] satisfies ControlModeSetting[];

/** Voice control with nothing chosen yet (and the home window not yet used). */
const DEFAULT_CONTROL_MODE: ControlModeSetting = "voice";

/**
 * How long each control mode stays on without a command when the user hasn't set gazeIdleMs: voice mode is quiet
 * between requests, so it waits longer than the head pointer (whose camera and pointer are the costlier things to
 * leave running).
 */
export const CONTROL_IDLE_DEFAULT_MS: Record<ControlModeSetting, number> = { voice: 300_000, head: 120_000 };

/** Ollama's own default port; the model is the one already installed for the launcher's local AI. */
const DEFAULT_VOICE_AI_MODEL = "qwen3:8b";
const DEFAULT_VOICE_AI_PORT = 11434;
const MAX_PORT = 65_535;

/** Which AI picks the PC agent's calls: the local model, or Claude on Andrei's own key (brief cloud-brain, 2026-11-25). */
export type AgentBrainSetting = "local" | "claude";
const AGENT_BRAINS: readonly string[] = ["local", "claude"] satisfies AgentBrainSetting[];
/** Andrei sets the cap; one dollar is many hundreds of Haiku requests. */
const DEFAULT_CLOUD_DAILY_USD = 1;
/** The PocketNotch bridge's loopback port (contract: pocketnotch-jev-contract.md). */
const DEFAULT_BRIDGE_PORT = 47_615;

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
  /** Absent: the user has never chosen (the home window opens); controlMode() then reads "voice". */
  controlMode?: ControlModeSetting;
  /** Lets the local AI turn phrases the grammar can't parse into steps. Everything else works without it. */
  voiceAi: boolean;
  /** The Ollama model for voice control; it must be a local one. */
  voiceAiModel: string;
  /** Ollama's loopback port. */
  voiceAiPort: number;
  /** When set, only phrases that start with it are commands. Absent: every phrase is. */
  voiceWakeWord?: string;
  /**
   * The PC agent: a phrase the planner can't turn into steps, or any request about files, goes to it (needs voiceAi).
   * On by default (Andrei: "act on anything told to it", 2026-11-11); false turns it off.
   */
  voiceAgent: boolean;
  /** The PC agent may offer run_command (always behind "confirm"). Off by default until the rest has been tried. */
  voiceAgentCommands: boolean;
  /**
   * "claude": the agent's calls are picked by Claude through the API, only while a key is saved (PocketNotch's PC
   * page; saving one sets this, removing it sets "local"); without one, the local model. "local" (the default):
   * everything stays on this PC.
   */
  voiceAgentBrain: AgentBrainSetting;
  /** The Claude model for the cloud brain: one of CLOUD_MODELS. */
  voiceAgentCloudModel: CloudModelId;
  /** Past this many dollars of cloud use in a day, the rest of the day uses the local model. */
  voiceAgentCloudDailyUsd: number;
  /** The PocketNotch bridge: a token-gated HTTP server on 127.0.0.1 that takes a spoken command as a WAV. Off unless true. */
  bridgeEnabled: boolean;
  /** The bridge's loopback port. */
  bridgePort: number;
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
    voiceAi: true,
    voiceAiModel: DEFAULT_VOICE_AI_MODEL,
    voiceAiPort: DEFAULT_VOICE_AI_PORT,
    voiceAgent: true,
    voiceAgentCommands: false,
    voiceAgentBrain: "local",
    voiceAgentCloudModel: DEFAULT_CLOUD_MODEL,
    voiceAgentCloudDailyUsd: DEFAULT_CLOUD_DAILY_USD,
    bridgeEnabled: false,
    bridgePort: DEFAULT_BRIDGE_PORT,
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

/**
 * The voice keys are read by code that trusts their type: a non-boolean voiceAi, a port that isn't a port, or a
 * mode that is neither would reach fetch URLs and mode switches. Each bad value falls back, and says so.
 */
function withValidVoiceKeys(config: Config, defaults: Config, log: Logger): Config {
  const out = { ...config };
  // Absent is meaningful (never chosen); present must be one of the two modes.
  if (out.controlMode !== undefined && (typeof out.controlMode !== "string" || !CONTROL_MODES.includes(out.controlMode))) {
    log.warn("config_value_invalid", { key: "controlMode" });
    delete out.controlMode;
  }
  if (typeof out.voiceAi !== "boolean") {
    log.warn("config_value_invalid", { key: "voiceAi" });
    out.voiceAi = defaults.voiceAi;
  }
  if (typeof out.voiceAiModel !== "string" || out.voiceAiModel.trim() === "") {
    log.warn("config_value_invalid", { key: "voiceAiModel" });
    out.voiceAiModel = defaults.voiceAiModel;
  }
  if (typeof out.voiceAiPort !== "number" || !Number.isInteger(out.voiceAiPort) || out.voiceAiPort < 1 || out.voiceAiPort > MAX_PORT) {
    log.warn("config_value_invalid", { key: "voiceAiPort" });
    out.voiceAiPort = defaults.voiceAiPort;
  }
  if (typeof out.voiceAgent !== "boolean") {
    // Not the default: a value someone wrote but mistyped ("no", 0) more likely meant off, and off is the safe side.
    log.warn("config_value_invalid", { key: "voiceAgent" });
    out.voiceAgent = false;
  }
  if (typeof out.voiceAgentCommands !== "boolean") {
    log.warn("config_value_invalid", { key: "voiceAgentCommands" });
    out.voiceAgentCommands = defaults.voiceAgentCommands;
  }
  if (typeof out.voiceAgentBrain !== "string" || !AGENT_BRAINS.includes(out.voiceAgentBrain)) {
    // Local: a value nobody meant must never send anything off the PC.
    log.warn("config_value_invalid", { key: "voiceAgentBrain" });
    out.voiceAgentBrain = "local";
  }
  if (!isCloudModel(out.voiceAgentCloudModel)) {
    log.warn("config_value_invalid", { key: "voiceAgentCloudModel" });
    out.voiceAgentCloudModel = defaults.voiceAgentCloudModel;
  }
  if (typeof out.voiceAgentCloudDailyUsd !== "number" || !Number.isFinite(out.voiceAgentCloudDailyUsd) || out.voiceAgentCloudDailyUsd < 0) {
    log.warn("config_value_invalid", { key: "voiceAgentCloudDailyUsd" });
    out.voiceAgentCloudDailyUsd = defaults.voiceAgentCloudDailyUsd;
  }
  if (typeof out.bridgeEnabled !== "boolean") {
    // Off: a value nobody meant must never open a port.
    log.warn("config_value_invalid", { key: "bridgeEnabled" });
    out.bridgeEnabled = false;
  }
  if (typeof out.bridgePort !== "number" || !Number.isInteger(out.bridgePort) || out.bridgePort < 1 || out.bridgePort > MAX_PORT) {
    log.warn("config_value_invalid", { key: "bridgePort" });
    out.bridgePort = defaults.bridgePort;
  }
  if (out.voiceWakeWord !== undefined && (typeof out.voiceWakeWord !== "string" || out.voiceWakeWord.trim() === "")) {
    log.warn("config_value_invalid", { key: "voiceWakeWord" });
    delete out.voiceWakeWord;
  }
  return out;
}

/** The idle time for the configured mode: the user's own gazeIdleMs if set, else that mode's default. */
export function gazeIdleMs(config: Config): number {
  return config.gazeIdleMs ?? GAZE_IDLE_DEFAULT_MS[config.gazeMode];
}

/** The mode Ctrl+Alt+G starts: the user's choice, or voice control when they have not chosen. */
export function controlMode(config: Config): ControlModeSetting {
  return config.controlMode ?? DEFAULT_CONTROL_MODE;
}

/**
 * The idle time for the chosen control mode: the user's own gazeIdleMs if set, else the mode's default. Head mode
 * with gazeMode "icons" is v1's icon highlight, which keeps its own short time.
 */
export function controlIdleMs(config: Config): number {
  if (config.gazeIdleMs !== undefined) return config.gazeIdleMs;
  const mode = controlMode(config);
  if (mode === "head" && config.gazeMode === "icons") return gazeIdleMs(config);
  return CONTROL_IDLE_DEFAULT_MS[mode];
}

/** The keys a fresh install leaves out of config.json: the defaults apply without being written, so a later default change reaches everyone who never set them. */
const UNWRITTEN_DEFAULT_KEYS = ["voiceAi", "voiceAiModel", "voiceAiPort", "voiceAgent", "voiceAgentCommands", "voiceAgentBrain", "voiceAgentCloudModel", "voiceAgentCloudDailyUsd", "bridgeEnabled", "bridgePort"] as const;

export function loadConfig(dir: string, log: Logger, platform: Platform = currentPlatform()): LoadedConfig {
  const home = os.homedir();
  const defaults = defaultConfig(platform, home, platform === "linux" ? readUserDirs(process.env, home) : {});
  const file = path.join(dir, "config.json");
  if (!existsSync(file)) {
    mkdirSync(dir, { recursive: true });
    const toWrite: Partial<Config> = { ...defaults };
    for (const key of UNWRITTEN_DEFAULT_KEYS) delete toWrite[key];
    writeFileSync(file, JSON.stringify(toWrite, null, 2));
    return { config: defaults, created: true, file };
  }
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, "")) as Partial<Config>;
    const merged = withValidGazeKeys({ ...defaults, ...parsed }, defaults, log);
    return { config: withValidVoiceKeys(merged, defaults, log), created: false, file };
  } catch (err) {
    // A typo in the user's file must not wipe it: run on defaults and say so.
    log.error("config_invalid", { file, error: String(err) });
    return { config: defaults, created: false, file };
  }
}

/**
 * Changes only the given keys in config.json (the home window's choices), keeping the user's other keys and the
 * file's 2-space JSON, line endings and final newline. `undefined` removes a key. A file that fails to parse is
 * left exactly as it is: returns false and logs the error; the log carries key names, never values (a wake word
 * is the user's own).
 */
export function saveConfigPatch(dir: string, patch: Partial<Config>, log: Logger): boolean {
  const file = path.join(dir, "config.json");
  try {
    let raw = "";
    let current: Record<string, unknown> = {};
    if (existsSync(file)) {
      raw = readFileSync(file, "utf8").replace(/^﻿/, "");
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("config.json is not a JSON object");
      current = parsed as Record<string, unknown>;
    }
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) delete current[key];
      else current[key] = value;
    }
    let text = JSON.stringify(current, null, 2);
    if (raw.includes("\r\n")) text = text.replace(/\n/g, "\r\n");
    if (/\r?\n$/.test(raw)) text += raw.includes("\r\n") ? "\r\n" : "\n";
    mkdirSync(dir, { recursive: true });
    // Write beside it, then rename: a crash mid-write must not leave the user's config half-written.
    const temp = `${file}.tmp`;
    writeFileSync(temp, text);
    renameSync(temp, file);
    log.info("config_saved", { keys: Object.keys(patch) });
    return true;
  } catch (err) {
    log.error("config_save_failed", { file, error: String(err) });
    return false;
  }
}

/**
 * Sets the PC agent's brain now and in config.json. In PocketNotch the Claude key saved on the PC page is the choice
 * (Andrei, 2026-11-30: "switch the AI behind it to just claude"): saving one picks Claude, removing it picks local.
 */
export function setAgentBrain(config: Config, brain: AgentBrainSetting, dir: string, log: Logger): void {
  if (config.voiceAgentBrain === brain) return;
  config.voiceAgentBrain = brain;
  saveConfigPatch(dir, { voiceAgentBrain: brain }, log);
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
