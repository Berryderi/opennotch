// Starts a helper script (resources/gaze-cursor.ps1, resources/control-helper.ps1) as a hidden PowerShell child and
// wraps its pipes as a HelperProcess. Node only (child_process); used by main and by the Windows-only script tests.
import { spawn } from "node:child_process";
import path from "node:path";
import readline from "node:readline";
import type { HelperProcess } from "../core/helperClient";
import { scrubError } from "../core/gaze/scrub";
import type { Logger } from "../core/log";

/**
 * PowerShell by its full path: a bare "powershell.exe" is looked up in the app's folder and the current folder
 * before System32, so a planted copy there would run instead (and this one sends input for the whole session).
 */
const POWERSHELL = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
/** PowerShell's own errors (a compile failure) are logged, at most this many lines per helper. */
const MAX_STDERR_LINES = 5;

/** `logPrefix` names the log events (`${logPrefix}_spawn_failed`, `${logPrefix}_stderr`): the control helper uses its own. */
export function spawnHelperProcess(script: string, ownerPid: number, log: Logger, profileDir: string, logPrefix = "gaze_helper"): HelperProcess {
  const child = spawn(POWERSHELL, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, String(ownerPid)], {
    cwd: path.dirname(script),
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const exitCallbacks: ((code: number | null) => void)[] = [];
  const exited = (code: number | null): void => {
    for (const callback of exitCallbacks) callback(code);
  };
  child.on("exit", (code) => exited(code));
  // Spawning failed (no powershell.exe): no "exit" follows.
  child.on("error", (err) => {
    log.error(`${logPrefix}_spawn_failed`, { error: scrubError(String(err), "", profileDir) });
    exited(null);
  });
  // A write after the helper died fails later on the pipe; "exit" has already said so.
  child.stdin.on("error", () => {});
  let stderrLines = 0;
  readline.createInterface({ input: child.stderr }).on("line", (line) => {
    if (stderrLines++ < MAX_STDERR_LINES) log.warn(`${logPrefix}_stderr`, { line: scrubError(line, "", profileDir) });
  });
  const lines = readline.createInterface({ input: child.stdout });
  return {
    write: (line) => {
      if (child.stdin.writable) child.stdin.write(`${line}\n`);
    },
    onLine: (callback) => void lines.on("line", callback),
    onExit: (callback) => void exitCallbacks.push(callback),
    kill: () => void child.kill(),
  };
}
