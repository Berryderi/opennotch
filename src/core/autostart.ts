import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/** XDG autostart: desktops start every entry in this folder at login. */
export function autostartFile(env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): string {
  const configHome = env.XDG_CONFIG_HOME || path.posix.join(home, ".config");
  return path.posix.join(configHome, "autostart", "jev-launcher.desktop");
}

/**
 * Quotes one Exec argument per the Desktop Entry spec: escape `"` `` ` `` `$` `\` inside the quotes,
 * then double every backslash again because Exec is itself an escaped string value.
 */
function quoteExecArg(arg: string): string {
  return `"${arg.replace(/([\\"`$])/g, "\\$1").replace(/\\/g, "\\\\")}"`;
}

export function autostartEntry(electronExe: string, appPath: string): string {
  return [
    "[Desktop Entry]",
    "Type=Application",
    "Name=Jev Launcher",
    "Comment=Hotkey launcher (Ctrl+Alt+Space)",
    `Exec=${quoteExecArg(electronExe)} ${quoteExecArg(appPath)}`,
    "X-GNOME-Autostart-enabled=true",
    "",
  ].join("\n");
}

export function setAutostart(enabled: boolean, file: string, content: string): void {
  if (enabled) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  } else {
    rmSync(file, { force: true });
  }
}

export function isAutostartEnabled(file: string): boolean {
  return existsSync(file);
}
