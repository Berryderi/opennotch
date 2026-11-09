// Starts resources/gaze-cursor.ps1 as a hidden PowerShell child and wraps its pipes as a HelperProcess. Node
// only (child_process); used by main and by the Windows-only script test.
import { spawn } from "node:child_process";
import readline from "node:readline";
import type { HelperProcess } from "../core/gaze/cursorHelper";
import { scrubError } from "../core/gaze/scrub";
import type { Logger } from "../core/log";

/** PowerShell's own errors (a compile failure) are logged, at most this many lines per helper. */
const MAX_STDERR_LINES = 5;

export function spawnHelperProcess(script: string, ownerPid: number, log: Logger, profileDir: string): HelperProcess {
  const child = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, String(ownerPid)], {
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
    log.error("gaze_helper_spawn_failed", { error: scrubError(String(err), "", profileDir) });
    exited(null);
  });
  // A write after the helper died fails later on the pipe; "exit" has already said so.
  child.stdin.on("error", () => {});
  let stderrLines = 0;
  readline.createInterface({ input: child.stderr }).on("line", (line) => {
    if (stderrLines++ < MAX_STDERR_LINES) log.warn("gaze_helper_stderr", { line: scrubError(line, "", profileDir) });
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
