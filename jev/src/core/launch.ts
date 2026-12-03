import { spawn } from "node:child_process";
import { expandEnv } from "./config";
import type { Logger } from "./log";
import { currentPlatform, type Platform } from "./platform";
import { openingSource } from "./relatedWords";
import type { LaunchOutcome, Target } from "./types";

export interface Command {
  file: string;
  args: string[];
  /** The folder it starts in; the app's own when left out. */
  cwd?: string;
}

export class LaunchError extends Error {
  override name = "LaunchError";
}

function requireChrome(chromeExe: string | null): string {
  if (!chromeExe) throw new LaunchError("Chrome was not found");
  return chromeExe;
}

export function commandFor(target: Target, chromeExe: string | null, platform: Platform = currentPlatform()): Command {
  const spec = target.entry.launch;
  switch (spec.type) {
    case "appsFolder":
      return { file: "explorer.exe", args: [`shell:AppsFolder\\${spec.appId}`] };
    case "desktopFile":
      return { file: "gio", args: ["launch", spec.path] };
    case "uri":
      if (platform === "linux") return { file: "xdg-open", args: [spec.uri] };
      // explorer.exe silently ignores custom-protocol URIs with a query string (Epic's launch links).
      return { file: "rundll32.exe", args: ["url.dll,FileProtocolHandler", spec.uri] };
    case "folder":
      return { file: platform === "linux" ? "xdg-open" : "explorer.exe", args: [expandEnv(spec.path)] };
    case "chrome":
      return { file: requireChrome(chromeExe), args: [`--profile-directory=${spec.profileDir}`] };
    case "website": {
      const dir = target.profileDir ?? spec.defaultProfile;
      return { file: requireChrome(chromeExe), args: [...(dir ? [`--profile-directory=${dir}`] : []), spec.url] };
    }
    case "page": {
      const best = spec.sources[0];
      if (!best) throw new LaunchError(`${target.entry.label} has no profile to open in`);
      const dir = target.profileDir ?? best.profileDir;
      return { file: requireChrome(chromeExe), args: [`--profile-directory=${dir}`, openingSource(spec.sources, dir)!.url] };
    }
  }
}

/**
 * An https address in Chrome (the agent's search_web), in a profile folder when given. Only https: an argument that
 * starts with "--" would be a Chrome switch, and no other scheme is ever the agent's to open.
 */
export function browserCommand(url: string, chromeExe: string | null, profileDir: string | null): Command {
  if (!url.startsWith("https://")) throw new LaunchError("only https addresses are opened");
  return { file: requireChrome(chromeExe), args: [...(profileDir ? [`--profile-directory=${profileDir}`] : []), url] };
}

/** Starts the process and lets it outlive the launcher; argument array, no shell. */
export function spawnDetached(cmd: Command, onError: (err: Error) => void): void {
  const child = spawn(cmd.file, cmd.args, { detached: true, stdio: "ignore" });
  child.on("error", onError);
  child.unref();
}

/**
 * Starts the process like spawnDetached, and resolves once Windows has started it (true) or refused it (false): a
 * missing or broken program is reported, not claimed done (open_with, review round 1). Argument array, no shell.
 */
export function startDetached(cmd: Command): Promise<boolean> {
  if (/(^|[\\/])conhost\.exe$/i.test(cmd.file)) return startConsole(cmd);
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(cmd.file, cmd.args, { detached: true, stdio: "ignore", ...(cmd.cwd !== undefined ? { cwd: cmd.cwd } : {}) });
    } catch {
      resolve(false);
      return;
    }
    child.once("spawn", () => {
      child.unref();
      resolve(true);
    });
    child.once("error", () => resolve(false));
  });
}

/** How long a console must stay up to count as started. */
const CONSOLE_ALIVE_MS = 1000;

/** Fixed text: the program, its arguments and the folder come in as variables, never as PowerShell. */
const START_CONSOLE = `
$i = New-Object Diagnostics.ProcessStartInfo $env:OPENNOTCH_LAUNCH_FILE, $env:OPENNOTCH_LAUNCH_ARGS
$i.UseShellExecute = $true
if ($env:OPENNOTCH_LAUNCH_CWD) { $i.WorkingDirectory = $env:OPENNOTCH_LAUNCH_CWD }
Remove-Item Env:OPENNOTCH_LAUNCH_*
try { $p = [Diagnostics.Process]::Start($i) } catch { exit 1 }
if ($p.WaitForExit(${CONSOLE_ALIVE_MS})) { exit 1 }
exit 0`;

/** One argument as Windows programs read it back (CommandLineToArgvW): backslashes count only before a quote. */
const quoteArg = (arg: string): string => `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`;

/**
 * Starts conhost.exe with a window. Given any input and output to use, as spawn always does ("ignore" is NUL), conhost
 * opens no window, reads the end of that input and quits with its program; Windows' own start (UseShellExecute) gives
 * it none. Resolves false when it did not start or ended at once.
 */
function startConsole(cmd: Command): Promise<boolean> {
  return new Promise((resolve) => {
    const powershell = `${process.env.SystemRoot ?? "C:\\Windows"}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
    const env = { ...process.env, OPENNOTCH_LAUNCH_FILE: cmd.file, OPENNOTCH_LAUNCH_ARGS: cmd.args.map(quoteArg).join(" "), OPENNOTCH_LAUNCH_CWD: cmd.cwd ?? "" };
    const child = spawn(powershell, ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(START_CONSOLE, "utf16le").toString("base64")], { env, stdio: "ignore", windowsHide: true });
    child.once("exit", (code) => resolve(code === 0));
    child.once("error", () => resolve(false));
  });
}

export function launchAll(
  targets: Target[],
  chromeExe: string | null,
  log: Logger,
  run: (cmd: Command) => void = (cmd) => spawnDetached(cmd, (err) => log.error("spawn_failed", { file: cmd.file, error: String(err) })),
): LaunchOutcome[] {
  return targets.map((t): LaunchOutcome => {
    try {
      run(commandFor(t, chromeExe));
      log.info("launched", { entryId: t.entry.id, profileDir: t.profileDir });
      return { label: t.entry.label, ok: true };
    } catch (err) {
      log.error("launch_failed", { entryId: t.entry.id, error: String(err) });
      return { label: t.entry.label, ok: false, error: String(err) };
    }
  });
}
