// Server side only: where jev-launcher's local bridge lives (pocketnotch-jev-contract.md). The token comes from this
// file and must never reach the browser.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type Bridge = { port: number; token: string };

/** JEV_BRIDGE_FILE, else %APPDATA%\jev-launcher\bridge.json on Windows, else ~/.config/jev-launcher/bridge.json. */
export function defaultBridgeFile(
  env: Record<string, string | undefined> = process.env,
  platform: string = process.platform,
  home: string = homedir(),
): string {
  const set = env.JEV_BRIDGE_FILE?.trim();
  if (set) return set;
  if (platform === "win32") return join(env.APPDATA || join(home, "AppData", "Roaming"), "jev-launcher", "bridge.json");
  return join(home, ".config", "jev-launcher", "bridge.json");
}

/** {port, token} from the bridge file, or null when it is missing or not what jev writes. */
export function readBridge(file: string = defaultBridgeFile()): Bridge | null {
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as { port?: unknown; token?: unknown };
    const { port, token } = raw;
    if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) return null;
    if (typeof token !== "string" || !token) return null;
    return { port, token };
  } catch {
    return null;
  }
}
