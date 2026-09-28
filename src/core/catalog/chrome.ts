import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { Config, Website } from "../config";
import type { Platform } from "../platform";
import type { ChromeProfile, Entry } from "../types";

const execFileP = promisify(execFile);
const CHROME_REG_KEY = "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\chrome.exe";
/** Chrome's placeholder for a personal (non-Workspace) Google account. */
const NO_HOSTED_DOMAIN = "NO_HOSTED_DOMAIN";

export interface Browser {
  name: "Chrome" | "Chromium";
  exe: string;
  localState: string;
}

/** Linux browsers in order of preference: executable names on PATH, and where each keeps its profiles. */
const LINUX_BROWSERS: { name: Browser["name"]; bins: string[]; stores: string[] }[] = [
  { name: "Chrome", bins: ["google-chrome", "google-chrome-stable"], stores: [".config/google-chrome"] },
  { name: "Chromium", bins: ["chromium", "chromium-browser"], stores: [".config/chromium", "snap/chromium/common/chromium"] },
];

interface LocalState {
  profile?: { info_cache?: Record<string, { name?: string; hosted_domain?: string }> };
}

/**
 * `nicknames` keys may be a profile folder ("Profile 5") or a display name ("mvsb.ca"), in any case, or a
 * Workspace domain that one profile alone has and none is named: Chrome names that profile differently
 * on each device ("mvsb.ca" on Windows, "Your Chrome" on Ubuntu), so the domain is the key both share.
 */
export function parseChromeProfiles(localState: string, nicknames: Record<string, string[]>): ChromeProfile[] {
  const cache = (JSON.parse(localState.replace(/^\uFEFF/, "")) as LocalState).profile?.info_cache ?? {};
  const byKey = new Map(Object.entries(nicknames).map(([key, nicks]) => [key.toLowerCase(), nicks]));
  const infos = Object.entries(cache).map(([dir, info]) => ({
    dir,
    name: info.name?.trim() || dir,
    domain: info.hosted_domain && info.hosted_domain !== NO_HOSTED_DOMAIN ? info.hosted_domain : undefined,
  }));
  const named = new Set(infos.flatMap((i) => [i.dir.toLowerCase(), i.name.toLowerCase()]));
  const domainCount = new Map<string, number>();
  for (const i of infos) if (i.domain) domainCount.set(i.domain.toLowerCase(), (domainCount.get(i.domain.toLowerCase()) ?? 0) + 1);
  const byDomain = (domain: string | undefined): string[] | undefined => {
    const key = domain?.toLowerCase();
    return key && !named.has(key) && domainCount.get(key) === 1 ? byKey.get(key) : undefined;
  };
  const profiles = infos.map(({ dir, name, domain }): ChromeProfile => {
    const nicks = byKey.get(dir.toLowerCase()) ?? byKey.get(name.toLowerCase()) ?? byDomain(domain) ?? [];
    const nick = nicks[0];
    const plain = domain && domain.toLowerCase() !== name.toLowerCase() ? `${name} (${domain})` : name;
    const label = !nick ? plain : nick.toLowerCase() === name.toLowerCase() ? nick : `${nick} (${name})`;
    return { dir, label, aliases: [dir, name, ...nicks].map((s) => s.toLowerCase()) };
  });
  const counts = new Map<string, number>();
  for (const p of profiles) counts.set(p.label, (counts.get(p.label) ?? 0) + 1);
  return profiles.map((p) => ((counts.get(p.label) ?? 0) > 1 ? { ...p, label: `${p.label} [${p.dir}]` } : p));
}

/** Resolves a folder name, label, display name or nickname to a profile folder. */
export function findProfileDir(ref: string | undefined, profiles: ChromeProfile[]): string | undefined {
  if (!ref) return undefined;
  const key = ref.toLowerCase();
  return profiles.find((p) => p.dir.toLowerCase() === key || p.label.toLowerCase() === key || p.aliases?.includes(key))?.dir;
}

/** Turns the profile references in config into folders that exist on this device. */
export function applyProfileRefs(config: Config, profiles: ChromeProfile[]): { websites: Website[]; personalProfiles: string[] } {
  const websites = config.websites.map((w): Website => {
    const defaultProfile = findProfileDir(w.defaultProfile, profiles);
    const { defaultProfile: _ref, ...rest } = w;
    return defaultProfile === undefined ? rest : { ...rest, defaultProfile };
  });
  const personal = config.personalProfiles.map((ref) => findProfileDir(ref, profiles)).filter((d): d is string => d !== undefined);
  return { websites, personalProfiles: personal.length > 0 ? personal : profiles.map((p) => p.dir) };
}

export function chromeEntries(profiles: ChromeProfile[], browserName: Browser["name"] = "Chrome"): Entry[] {
  return profiles.map((p): Entry => ({
    id: `chrome:${p.dir}`,
    kind: "chrome",
    label: `${browserName} – ${p.label}`,
    launch: { type: "chrome", profileDir: p.dir },
  }));
}

export async function readChromeProfiles(localStatePath: string, nicknames: Record<string, string[]>): Promise<ChromeProfile[]> {
  let raw: string;
  try {
    raw = await readFile(localStatePath, "utf8");
  } catch {
    return []; // The browser has never been opened for this user.
  }
  return parseChromeProfiles(raw, nicknames);
}

async function registryChromePath(): Promise<string | null> {
  try {
    const { stdout } = await execFileP("reg.exe", ["query", CHROME_REG_KEY, "/ve"], { windowsHide: true });
    return /REG_SZ\s+(.+)/.exec(stdout)?.[1]?.trim() ?? null;
  } catch {
    return null; // Key absent: fall back to the standard install paths.
  }
}

export async function findBrowser(
  platform: Platform,
  env: NodeJS.ProcessEnv = process.env,
  home: string = os.homedir(),
  exists: (p: string) => boolean = existsSync,
): Promise<Browser | null> {
  if (platform === "win32") {
    const relative = path.win32.join("Google", "Chrome", "Application", "chrome.exe");
    const candidates = [
      await registryChromePath(),
      path.win32.join(env.ProgramFiles ?? "C:\\Program Files", relative),
      path.win32.join(env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", relative),
      path.win32.join(env.LOCALAPPDATA ?? "", relative),
    ];
    const exe = candidates.find((c): c is string => !!c && exists(c));
    if (!exe) return null;
    return { name: "Chrome", exe, localState: path.win32.join(env.LOCALAPPDATA ?? "", "Google", "Chrome", "User Data", "Local State") };
  }
  const pathDirs = (env.PATH ?? "").split(":").filter(Boolean);
  for (const browser of LINUX_BROWSERS) {
    const exe = pathDirs.flatMap((dir) => browser.bins.map((bin) => path.posix.join(dir, bin))).find(exists);
    if (!exe) continue;
    const stores = browser.stores.map((s) => path.posix.join(home, s, "Local State"));
    return { name: browser.name, exe, localState: stores.find(exists) ?? stores[0]! };
  }
  return null;
}
