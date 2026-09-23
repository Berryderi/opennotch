import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Entry } from "../types";
import { cleanName } from "./epic";

const execFileP = promisify(execFile);
const MAX_POWERSHELL_OUTPUT_BYTES = 16 * 1024 * 1024;
const JUNK = /uninstall|readme|documentation|\bhelp\b|release notes|license|website|support center|^about /i;
const GET_START_APPS =
  "[Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-StartApps | Select-Object Name, AppID | ConvertTo-Json -Compress";

interface StartApp {
  Name?: string;
  AppID?: string;
}

export function parseStartApps(json: string): Entry[] {
  const trimmed = json.replace(/^﻿/, "").trim();
  if (!trimmed) return [];
  const raw = JSON.parse(trimmed) as StartApp | StartApp[];
  const list = Array.isArray(raw) ? raw : [raw];
  const seen = new Set<string>();
  const out: Entry[] = [];
  for (const app of list) {
    const name = app.Name ? cleanName(app.Name) : "";
    const appId = app.AppID?.trim() ?? "";
    if (!name || !appId || /^https?:\/\//i.test(appId) || JUNK.test(name)) continue;
    // Chrome is represented once per profile instead (see chrome.ts).
    if (/^google chrome$/i.test(name)) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ id: `app:${appId}`, kind: "app", label: name, launch: { type: "appsFolder", appId } });
  }
  return out;
}

export async function readStartApps(): Promise<Entry[]> {
  const { stdout } = await execFileP("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", GET_START_APPS], {
    windowsHide: true,
    maxBuffer: MAX_POWERSHELL_OUTPUT_BYTES,
  });
  return parseStartApps(stdout);
}
