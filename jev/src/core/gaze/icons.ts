import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import type { Logger } from "../log";

/** One desktop icon: `x`/`y` are the icon image's centre. */
export interface DesktopIcon {
  name: string;
  path: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The shape of Electron's `screen.getPrimaryDisplay()` that icon conversion needs (kept dependency-free). */
export interface Display {
  bounds: { x: number; y: number; width: number; height: number };
  scaleFactor: number;
}

/** `execFile`'s shape, narrowed to what `readDesktopIcons` uses, so a test can supply a fake. */
export type Exec = (file: string, args: string[], options: { windowsHide: boolean; maxBuffer: number }) => Promise<{ stdout: string }>;

const execFileP = promisify(execFile);
const defaultExec: Exec = (file, args, options) => execFileP(file, args, options);

// desktop-icons.ps1 output is one small JSON array (tens of icons); this is only a safety cap.
const MAX_POWERSHELL_OUTPUT_BYTES = 16 * 1024 * 1024;

function isDesktopIcon(row: unknown): row is DesktopIcon {
  if (typeof row !== "object" || row === null) return false;
  const r = row as Record<string, unknown>;
  return (
    typeof r.name === "string" &&
    typeof r.path === "string" &&
    typeof r.x === "number" &&
    typeof r.y === "number" &&
    typeof r.w === "number" &&
    typeof r.h === "number"
  );
}

/** Parses `desktop-icons.ps1`'s stdout. Malformed rows are dropped rather than failing the whole list; invalid JSON is an empty list (the caller logs). */
export function parseIcons(json: string): DesktopIcon[] {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  return raw.filter(isDesktopIcon);
}

/**
 * Physical screen pixels → window pixels on the primary display, and drops icons outside it
 * (a second monitor). Matches the spike's `/icons.json` handler exactly.
 */
export function toPrimaryWindow(icons: DesktopIcon[], display: Display): DesktopIcon[] {
  const { bounds, scaleFactor } = display;
  return icons
    .map((icon) => ({
      ...icon,
      x: (icon.x - bounds.x * scaleFactor) / scaleFactor,
      y: (icon.y - bounds.y * scaleFactor) / scaleFactor,
      w: icon.w / scaleFactor,
      h: icon.h / scaleFactor,
    }))
    .filter((icon) => icon.x >= 0 && icon.y >= 0 && icon.x < bounds.width && icon.y < bounds.height);
}

/** Runs the read-only reader script and returns the icons it found; never throws. */
export async function readDesktopIcons(scriptPath: string, log: Logger, exec: Exec = defaultExec): Promise<DesktopIcon[]> {
  const started = Date.now();
  try {
    const { stdout } = await exec("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptPath], {
      windowsHide: true,
      maxBuffer: MAX_POWERSHELL_OUTPUT_BYTES,
    });
    const icons = parseIcons(stdout);
    log.info("gaze_icons_read", { count: icons.length, ms: Date.now() - started });
    return icons;
  } catch (err) {
    // Never log icon names or paths here: only the (generic) error message.
    log.error("gaze_icons_failed", { error: String(err) });
    return [];
  }
}

/** Where main finds the reader script at runtime, relative to the app's own path. */
export function desktopIconsScript(appPath: string): string {
  return path.join(appPath, "resources", "desktop-icons.ps1");
}
