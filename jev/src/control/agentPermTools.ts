// The PC agent's permanent tools, for real (design: docs/superpowers/specs/2026-11-11-pc-agent-design.md, phase 4):
// close a window, send a file or folder to the Recycle Bin, move or rename one, run a PowerShell command. The loop
// asks the owner to "confirm" every call before it gets here; this runner still enforces its own limits, so a call
// that fails them never acts, confirmed or not:
// - close_window: one window named by its title words (never "whatever is in front"), never an admin window.
// - delete and move: one existing path inside the user's own folders, no link or junction, never a user folder
//   itself or one that holds one; delete only to the Recycle Bin (refused where Windows would delete for good);
//   move never replaces anything.
// - run_command: refused while the launcher runs elevated and for the obvious security, encoded and hidden-code
//   forms (permRules.ts); PowerShell as the user, no profile, no window, 30 s then its process tree is ended (a program it
//   launched to run on its own is not, and the reply says so).
// Logs: the tool's name, whether it worked and how long it took; for a command, its outcome code. Never a path, a
// title, a command, its reason or its output.
import { spawn, execFile } from "node:child_process";
import { lstat } from "node:fs/promises";
import os from "node:os";
import type { AgentWrites } from "./agentWrites";
import path from "node:path";
import { insideOrSame, folderWord, userPath, USER_FOLDER_NAMES, type InsidePath, type UserFolders } from "../core/agent/actPaths";
import type { ToolCall } from "../core/agent/loop";
import { commandRefusal, windowLabel } from "../core/agent/permRules";
import { capText, checkArgs, TOOL_TEXT_CAP, type ToolResult, type ToolRunner } from "../core/agent/readTools";
import { toolByName } from "../core/agent/tools";
import type { ControlHelper, ControlHelperPort, FileOpFailure, InputFailure } from "../core/control/helper";
import type { Logger } from "../core/log";
import { checkOnDisk, errorKind, failureReason, relativeRefusal } from "./agentActTools";

/** What the permanent tools need from the voice session's control helper (ControlHelper has all of it). */
export type AgentPermHelper = Pick<ControlHelperPort, "windows" | "windowOp"> & Pick<ControlHelper, "recycle" | "move" | "elevated">;

export type CommandRun = { kind: "done"; code: number | null; stdout: string; stderr: string } | { kind: "timeout"; stdout: string; stderr: string } | { kind: "failed" };

export interface AgentPermDeps {
  helper: AgentPermHelper;
  /** Where the user's Desktop, Documents, Downloads, Pictures, Music and Videos folders are. */
  folders: () => UserFolders;
  log: Logger;
  /** Runs one PowerShell command; tests replace it. Default: runPowerShell. */
  runCommand?: (command: string) => Promise<CommandRun>;
  nowMs?: () => number;
  wait?: (ms: number) => Promise<void>;
  /** What the agent's file tools wrote this engine session (agentWrites.ts): move_file adds its destination. */
  writes?: AgentWrites;
}

export const PERM_TOOL_NAMES = ["close_window", "delete_to_recycle_bin", "move_file", "run_command"] as const;
export type PermToolName = (typeof PERM_TOOL_NAMES)[number];
const isPermTool = (name: string): name is PermToolName => (PERM_TOOL_NAMES as readonly string[]).includes(name);

/** A command is ended after this long, with the processes still under it (taskkill /T). */
export const COMMAND_TIMEOUT_MS = 30_000;
/** Output kept from each of stdout and stderr while a command runs: more than the model can be given anyway. */
export const COMMAND_OUTPUT_BYTES = TOOL_TEXT_CAP * 4;
/** A window asked to close gets this long before the list is read again to see whether it went. */
export const CLOSE_SETTLE_MS = 1000;

class Refusal extends Error {}

const CLOSE_REFUSALS: Record<InputFailure, string> = {
  elevated: "That is an admin window: it can't be closed from here.",
  gone: "That window has already closed.",
  blocked: "Windows refused to close that window.",
  changed: "Windows refused to close that window.",
  password: "Windows refused to close that window.",
};
/** What the model is told when the helper refuses a file operation (also the added tools' rename_file). */
export const FILE_REFUSALS: Record<FileOpFailure, string> = {
  nobin: "Not deleted: that drive's Recycle Bin is off or missing, so Windows would delete it for good.",
  toobig: "Not deleted: it is too big for the Recycle Bin (or holds too many files to check), so Windows would delete it for good.",
  gone: "No such file or folder.",
  blocked: "Windows refused: the item may be open in an app, or be a link.",
  exists: "Not moved: something is already at the new path, and nothing is ever replaced.",
  otherdrive: "A folder can't be moved to another drive.",
};

/** The window a close_window confirm showed: its handle and title. */
export interface ShownWindow {
  hwnd: number;
  title: string;
}

/**
 * The permanent runner, and the driver's hand-over of the one window the owner was shown in close_window's confirm,
 * for that call only, once (follow-up 5.3). close_window closes nothing else.
 */
export type AgentPermRunner = ToolRunner & { windowToClose(call: ToolCall, win: ShownWindow): void };

const NOT_SHOWN = "Nothing was closed: no window was shown to the owner for this call.";
const CHANGED = "Nothing was closed: the window shown to the owner has closed or changed since.";

/** The same key the driver uses for a call: the name and the arguments exactly as the model gave them. */
const callKey = (name: string, args: unknown): string => JSON.stringify([name, args]);

export function agentPermTools(deps: AgentPermDeps): AgentPermRunner {
  const nowMs = deps.nowMs ?? Date.now;
  /** The window handed over for the next close_window call (one use). */
  let toClose: (ShownWindow & { key: string }) | null = null;
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const runCommand = deps.runCommand ?? runPowerShell;

  /** One existing item inside the user's folders, never a user folder itself nor one that holds one. */
  const existingItem = async (raw: unknown): Promise<InsidePath> => {
    const folders = deps.folders();
    const checked = userPath(raw, folders);
    if (!checked.ok) throw new Refusal(checked.reason);
    const held = USER_FOLDER_NAMES.find((f) => insideOrSame(folders[f], checked.at.path));
    if (held) throw new Refusal(`That folder holds your ${folderWord(held)} folder: it can't be deleted or moved.`);
    const disk = await checkOnDisk(checked.at, "exists");
    if (!disk.ok) throw new Refusal(disk.reason);
    return checked.at;
  };

  /** Closes the handed-over window by its handle, only while it is still there, with the same title, and not admin. */
  const closeWindow = async (shown: ShownWindow | null): Promise<string> => {
    if (!shown) throw new Refusal(NOT_SHOWN);
    const target = (await deps.helper.windows()).find((w) => w.hwnd === shown.hwnd);
    if (!target || target.title !== shown.title) throw new Refusal(CHANGED);
    if (target.elevated) throw new Refusal(CLOSE_REFUSALS.elevated);
    const reply = await deps.helper.windowOp(target.hwnd, "close");
    if (!reply.ok) throw new Refusal(CLOSE_REFUSALS[reply.reason]);
    await wait(CLOSE_SETTLE_MS);
    const still = (await deps.helper.windows()).some((w) => w.hwnd === target.hwnd);
    const name = windowLabel(target);
    return still ? `Asked ${name} to close, but it is still open: it may be asking whether to save. read_screen shows what it asks.` : `Closed ${name}.`;
  };

  const recycle = async (raw: unknown): Promise<string> => {
    const at = await existingItem(raw);
    const reply = await deps.helper.recycle(at.path);
    if (!reply.ok) throw new Refusal(FILE_REFUSALS[reply.reason]);
    if (await lstat(at.path).then(() => true, () => false)) throw new Refusal("Windows said it was done, but it is still there.");
    return `Moved ${at.path} to the Recycle Bin: it can be restored from there.`;
  };

  const move = async (rawFrom: unknown, rawTo: unknown): Promise<string> => {
    // A path without its drive: refused, naming the full path it most likely means (eval m-shot-school). The model
    // calls again with that path, so what the owner confirms is the path that moves.
    const relative = (await relativeRefusal(rawFrom, deps.folders())) ?? (await relativeRefusal(rawTo, deps.folders()));
    if (relative !== null) throw new Refusal(relative);
    const from = await existingItem(rawFrom);
    const folders = deps.folders();
    const toChecked = userPath(rawTo, folders);
    if (!toChecked.ok) throw new Refusal(toChecked.reason);
    const to = toChecked.at;
    if (to.path === from.path) throw new Refusal("That is the same path: nothing to move.");
    const caseOnly = to.path.toLowerCase() === from.path.toLowerCase();
    if (!caseOnly && insideOrSame(to.path, from.path)) throw new Refusal("A folder can't be moved into itself.");
    // A rename that changes only the case finds the item itself at the new path: that is not something in the way.
    const disk = caseOnly ? await checkOnDisk(to, "exists") : await checkOnDisk(to, "absent");
    if (!disk.ok) throw new Refusal(disk.reason);
    deps.writes?.add(to.path);
    const reply = await deps.helper.move(from.path, to.path);
    if (!reply.ok) throw new Refusal(FILE_REFUSALS[reply.reason]);
    const arrived = await lstat(to.path).then(() => true, () => false);
    if (!arrived) throw new Refusal("Windows said it was done, but nothing is at the new path.");
    return `Moved ${from.path} to ${to.path}.`;
  };

  const command = async (text: string): Promise<string> => {
    const started = nowMs();
    const outcome = (code: string): void => deps.log.info("agent_command", { outcome: code, ms: nowMs() - started });
    const refused = commandRefusal(text);
    if (refused) {
      outcome("refused");
      throw new Refusal(refused);
    }
    // Fails closed: a launcher whose level can't be read is treated as elevated.
    const elevated = await deps.helper.elevated().catch(() => true);
    if (elevated) {
      outcome("elevated");
      throw new Refusal("The launcher is running as administrator, so commands are refused.");
    }
    const ran = await runCommand(text.trim());
    if (ran.kind === "failed") {
      outcome("failed");
      throw new Refusal("PowerShell could not be started.");
    }
    outcome(ran.kind === "timeout" ? "timeout" : ran.code === 0 ? "ok" : "exit_nonzero");
    return commandText(ran);
  };

  const run = (name: PermToolName, args: Record<string, unknown>, shown: ShownWindow | null): Promise<string> => {
    switch (name) {
      case "close_window":
        return closeWindow(shown);
      case "delete_to_recycle_bin":
        return recycle(args.path);
      case "move_file":
        return move(args.path, args.to);
      case "run_command":
        return command(args.command as string);
    }
  };

  const runner = async (name: string, raw: unknown): Promise<ToolResult> => {
    const started = nowMs();
    // A hand-over counts for the very next call, and only when it is the call it was made for.
    const shown = toClose !== null && toClose.key === callKey(name, raw) ? { hwnd: toClose.hwnd, title: toClose.title } : null;
    toClose = null;
    let result: ToolResult;
    if (!isPermTool(name)) {
      result = { ok: false, reason: toolByName(name) ? `${name} is not a permanent tool.` : "There is no tool by that name." };
    } else {
      const spec = toolByName(name);
      const checked = spec ? checkArgs(spec, raw) : { ok: false as const, reason: "There is no tool by that name." };
      if (!checked.ok) result = checked;
      else {
        try {
          result = { ok: true, text: capText(await run(name, checked.args, shown)) };
        } catch (err) {
          result = { ok: false, reason: err instanceof Refusal ? err.message : failureReason(err) };
          if (!(err instanceof Refusal)) deps.log.warn("agent_perm_failed", { tool: name, error: errorKind(err) });
        }
      }
    }
    deps.log.info("agent_perm", { tool: isPermTool(name) ? name : "unknown", ok: result.ok, ms: nowMs() - started });
    return result;
  };
  return Object.assign(runner, {
    windowToClose: (call: ToolCall, win: ShownWindow): void => {
      toClose = { key: callKey(call.name, call.args), hwnd: win.hwnd, title: win.title };
    },
  });
}

/** "Exit code 0. Output:\n…\nErrors:\n…", or what a time-out kept. */
function commandText(ran: Extract<CommandRun, { kind: "done" | "timeout" }>): string {
  const out = ran.stdout.trim();
  const err = ran.stderr.trim();
  const timedOut = ran.kind === "timeout";
  const head = timedOut ? `Stopped after ${COMMAND_TIMEOUT_MS / 1000} s: the command and the processes under it were ended; a program it launched to run on its own may still be running.` : `Exit code ${ran.code ?? "unknown"}`;
  if (!out && !err) return timedOut ? head : `${head}, no output.`;
  let text = timedOut ? head : `${head}.`;
  if (out) text += ` Output:\n${out}`;
  if (err) text += `${out ? "\n" : " "}Errors:\n${err}`;
  return text;
}

// ---------- PowerShell ----------

const SYSTEM_ROOT = process.env.SystemRoot ?? "C:\\Windows";
/** Full paths, so nothing earlier on PATH can stand in for them. */
const POWERSHELL = path.join(SYSTEM_ROOT, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const TASKKILL = path.join(SYSTEM_ROOT, "System32", "taskkill.exe");
/**
 * Put before the command: UTF-8 output (Windows PowerShell writes the console code page into a pipe otherwise), and no
 * progress bars (they arrive on stderr as serialized objects). Neither changes what the command does.
 */
const PREFIX = "$ProgressPreference = 'SilentlyContinue'; [Console]::OutputEncoding = [Text.Encoding]::UTF8; ";
/** After the tree is ended, how long to wait for the process's own close event before answering anyway. */
const KILL_GRACE_MS = 5000;

/**
 * Runs one command in Windows PowerShell as the user: no profile, no prompts, no window, the user's home folder as
 * the working folder. After `timeoutMs` its process tree is ended (taskkill /T /F); a
 * process already detached from the tree (Start-Process whose parent has exited) is not, so the reply never claims it. Keeps at most `maxBytes` of
 * each stream. Never logs anything.
 */
export function runPowerShell(command: string, timeoutMs = COMMAND_TIMEOUT_MS, maxBytes = COMMAND_OUTPUT_BYTES): Promise<CommandRun> {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(POWERSHELL, ["-NoProfile", "-NonInteractive", "-NoLogo", "-Command", PREFIX + command], {
        cwd: os.homedir(),
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch {
      resolve({ kind: "failed" });
      return;
    }
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let outBytes = 0;
    let errBytes = 0;
    let timedOut = false;
    let settled = false;
    const keep = (into: Buffer[], size: number, chunk: Buffer): number => {
      if (size >= maxBytes) return size;
      const part = chunk.subarray(0, maxBytes - size);
      into.push(part);
      return size + part.length;
    };
    child.stdout.on("data", (c: Buffer) => (outBytes = keep(out, outBytes, c)));
    child.stderr.on("data", (c: Buffer) => (errBytes = keep(err, errBytes, c)));
    const finish = (value: CommandRun): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const texts = () => ({ stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8") });
    const timer = setTimeout(() => {
      timedOut = true;
      const pid = child.pid;
      if (pid !== undefined) execFile(TASKKILL, ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, () => {});
      setTimeout(() => finish({ kind: "timeout", ...texts() }), KILL_GRACE_MS).unref();
    }, timeoutMs);
    child.on("error", () => finish({ kind: "failed" }));
    child.on("close", (code: number | null) => finish(timedOut ? { kind: "timeout", ...texts() } : { kind: "done", code, ...texts() }));
  });
}
