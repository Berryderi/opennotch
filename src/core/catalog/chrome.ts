import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { ChromeProfile, Entry } from "../types";

const execFileP = promisify(execFile);
const CHROME_REG_KEY = "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\chrome.exe";
const LOCAL_STATE = path.join(process.env.LOCALAPPDATA ?? "", "Google", "Chrome", "User Data", "Local State");

interface LocalState {
  profile?: { info_cache?: Record<string, { name?: string }> };
}

export function parseChromeProfiles(localState: string, nicknames: Record<string, string[]>): ChromeProfile[] {
  const cache = (JSON.parse(localState.replace(/^\uFEFF/, "")) as LocalState).profile?.info_cache ?? {};
  const profiles = Object.entries(cache).map(([dir, info]): ChromeProfile => {
    const name = info.name?.trim() || dir;
    const nick = nicknames[dir]?.[0];
    const label = !nick ? name : nick.toLowerCase() === name.toLowerCase() ? nick : `${nick} (${name})`;
    return { dir, label };
  });
  const counts = new Map<string, number>();
  for (const p of profiles) counts.set(p.label, (counts.get(p.label) ?? 0) + 1);
  return profiles.map((p) => ((counts.get(p.label) ?? 0) > 1 ? { ...p, label: `${p.label} [${p.dir}]` } : p));
}

export function chromeEntries(profiles: ChromeProfile[]): Entry[] {
  return profiles.map((p): Entry => ({
    id: `chrome:${p.dir}`,
    kind: "chrome",
    label: `Chrome – ${p.label}`,
    launch: { type: "chrome", profileDir: p.dir },
  }));
}

export async function readChromeProfiles(nicknames: Record<string, string[]>): Promise<ChromeProfile[]> {
  let raw: string;
  try {
    raw = await readFile(LOCAL_STATE, "utf8");
  } catch {
    return []; // Chrome is not installed for this user.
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

export async function findChromeExe(): Promise<string | null> {
  const relative = path.join("Google", "Chrome", "Application", "chrome.exe");
  const candidates = [
    await registryChromePath(),
    path.join(process.env.ProgramFiles ?? "C:\\Program Files", relative),
    path.join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", relative),
    path.join(process.env.LOCALAPPDATA ?? "", relative),
  ];
  return candidates.find((c): c is string => !!c && existsSync(c)) ?? null;
}
