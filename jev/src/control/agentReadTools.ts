// The PC agent's read tools, for real: system facts,
// windows, the launcher's apps, file search, file contents and the front window's named things. One call shape for
// the agent loop: (name, args) → { ok, text } or { ok: false, reason }, with the text cut to fit the local model.
// Reads only. Nothing any tool reads, and none of the model's arguments, is ever logged: the tool's name, whether
// it worked, how long it took and how many characters it returned.
import { open, lstat, realpath } from "node:fs/promises";
import os from "node:os";
import { officeText } from "../core/agent/docText";
import {
  capText,
  checkArgs,
  cpuLoadPercent,
  decodeText,
  formatApps,
  formatBattery,
  formatCpu,
  formatDisk,
  formatFiles,
  formatMemory,
  formatNetwork,
  formatRunningApps,
  formatScreen,
  formatTime,
  formatVolume,
  formatWindows,
  matchApps,
  MAX_READ_BYTES,
  pickWindow,
  readKind,
  READ_TOOL_NAMES,
  tidyText,
  TOOL_TEXT_CAP,
  type CoreTimes,
  type ReadToolName,
  type ToolResult,
  type ToolRunner,
} from "../core/agent/readTools";
import { toolByName } from "../core/agent/tools";
import { fileLabel, fileQueryWords } from "../core/control/files";
import type { ControlHelperPort, SysInfo, SysTopic } from "../core/control/helper";
import type { ScreenInfo } from "../core/control/screens";
import { HelperError } from "../core/helperClient";
import type { Logger } from "../core/log";
import type { Entry } from "../core/types";

/** What the read tools need from the voice session's control helper (ControlHelper has all of it). */
export type AgentReadHelper = Pick<ControlHelperPort, "windows" | "scan" | "find"> & { sysinfo(topic: SysTopic): Promise<SysInfo> };

export interface AgentReadDeps {
  helper: AgentReadHelper;
  /** The launcher's catalog entries: apps, games, sites, folders, pages. */
  apps: () => Promise<readonly Entry[]>;
  screens: () => ScreenInfo[];
  log: Logger;
  /** For timings. */
  nowMs?: () => number;
  clock?: () => Date;
  /** The PC's time zone; tests fix it. */
  timeZone?: string;
  cpus?: () => CoreTimes[];
  memory?: () => { total: number; free: number };
  wait?: (ms: number) => Promise<void>;
}

/** CPU load is measured over this long: one sample says nothing, a long one keeps the user waiting. */
export const CPU_SAMPLE_MS = 500;
/** Every fact, in the order "all" gives them. */
const ALL_TOPICS = ["time", "disk", "memory", "cpu", "battery", "network", "volume", "running_apps"] as const;
type Topic = (typeof ALL_TOPICS)[number];
const TOPIC_WORDS: Record<Topic, string> = { time: "Time", disk: "Disk space", memory: "Memory", cpu: "CPU load", battery: "Battery", network: "Network", volume: "Volume", running_apps: "Running apps" };

const isReadTool = (name: string): name is ReadToolName => (READ_TOOL_NAMES as readonly string[]).includes(name);

/** A refusal the model can act on, from a failure on the way. */
class Refusal extends Error {}

export function agentReadTools(deps: AgentReadDeps): ToolRunner {
  const nowMs = deps.nowMs ?? Date.now;
  const clock = deps.clock ?? (() => new Date());
  const cpus = deps.cpus ?? (() => os.cpus().map((c) => c.times));
  const memory = deps.memory ?? (() => ({ total: os.totalmem(), free: os.freemem() }));
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  const fact = async (topic: Topic): Promise<string> => {
    switch (topic) {
      case "time":
        return formatTime(clock(), deps.timeZone);
      case "memory": {
        const m = memory();
        return formatMemory(m.total, m.free);
      }
      case "cpu": {
        const before = cpus();
        await wait(CPU_SAMPLE_MS);
        const after = cpus();
        return formatCpu(cpuLoadPercent(before, after), after.length);
      }
      case "running_apps":
        return formatRunningApps(await deps.helper.windows());
      case "disk": {
        const info = await deps.helper.sysinfo("disk");
        return info.topic === "disk" ? formatDisk(info.drives) : "";
      }
      case "battery": {
        const info = await deps.helper.sysinfo("battery");
        return info.topic === "battery" ? formatBattery(info.battery) : "";
      }
      case "network": {
        const info = await deps.helper.sysinfo("network");
        return info.topic === "network" ? formatNetwork(info.adapters) : "";
      }
      case "volume": {
        const info = await deps.helper.sysinfo("volume");
        return info.topic === "volume" ? formatVolume(info.volume) : "";
      }
    }
  };

  const systemInfo = async (topic: Topic | "all"): Promise<string> => {
    if (topic !== "all") return fact(topic);
    // One fact that can't be read does not cost the others.
    const lines = await Promise.all(ALL_TOPICS.map((t) => fact(t).catch(() => `${TOPIC_WORDS[t]}: couldn't be read.`)));
    return lines.join("\n");
  };

  const findFiles = async (query: string): Promise<string> => {
    const words = fileQueryWords(query);
    if (!words) throw new Refusal("Give one to four words from the file's name.");
    const found = await deps.helper.find(words);
    if (!found.ok) throw new Refusal("Windows Search is off or refused the search.");
    return formatFiles(found.items);
  };

  const readScreen = async (query: string): Promise<string> => {
    const picked = pickWindow(await deps.helper.windows(), query);
    if (!picked.ok) throw new Refusal(picked.reason);
    return formatScreen(await deps.helper.scan(picked.window.hwnd));
  };

  const run = async (name: ReadToolName, args: Record<string, unknown>): Promise<string> => {
    switch (name) {
      case "system_info":
        return systemInfo(args.topic as Topic | "all");
      case "list_windows":
        return formatWindows(await deps.helper.windows(), deps.screens());
      case "find_apps": {
        const query = args.query as string;
        if (query.trim() === "") throw new Refusal("find_apps needs a name.");
        return formatApps(matchApps(query, await deps.apps()));
      }
      case "find_files":
        return findFiles(args.query as string);
      case "read_file":
        return readFile(args.path as string);
      case "read_screen":
        return readScreen((args.window as string | undefined) ?? "");
    }
  };

  return async (name: string, raw: unknown): Promise<ToolResult> => {
    const started = nowMs();
    let result: ToolResult;
    if (!isReadTool(name)) {
      result = { ok: false, reason: toolByName(name) ? `${name} is not a read tool.` : "There is no tool by that name." };
    } else {
      const checked = checkArgs(toolByName(name)!, raw);
      if (!checked.ok) result = checked;
      else {
        try {
          result = { ok: true, text: capText(await run(name, checked.args)) };
        } catch (err) {
          result = { ok: false, reason: failureReason(err) };
          if (!(err instanceof Refusal)) deps.log.warn("agent_read_failed", { tool: name, error: errorKind(err) });
        }
      }
    }
    // The tool's name only when it is one of ours: an unknown name is the model's own text.
    deps.log.info("agent_read", { tool: isReadTool(name) ? name : "unknown", ok: result.ok, ms: nowMs() - started, chars: result.ok ? result.text.length : 0 });
    return result;
  };
}

/** What went wrong, for the model. */
function failureReason(err: unknown): string {
  if (err instanceof Refusal) return err.message;
  if (err instanceof HelperError) {
    switch (err.reason) {
      case "timeout":
        return "The PC took too long to answer.";
      case "elevated":
        return "That is an admin window: it can't be read.";
      case "gone":
        return "That window has closed.";
      case "exited":
      case "stopped":
        return "Voice control's PC helper is not running.";
      default:
        return "Windows refused to read that.";
    }
  }
  return "Couldn't read that.";
}

/** A word safe to log: never an error's message, which can hold a path. */
function errorKind(err: unknown): string {
  if (err instanceof HelperError) return err.reason;
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[A-Z_]{1,32}$/.test(code) ? code : "error";
}

// ---------- read_file ----------

/**
 * A document's or text file's text, under its name. Checked in order: the path and type (pure rules), then on disk:
 * a file (not a folder or link), no link or junction anywhere in the path (the real path must be the path given),
 * not over 2 MB; then it is read once, never past the cap even if it grew meanwhile.
 */
async function readFile(filePath: string): Promise<string> {
  const kind = readKind(filePath);
  if (!kind.ok) throw new Refusal(kind.reason);
  // Big integers: a file's number (ino) does not fit a double exactly, and it is compared again once open.
  const stat = await lstat(filePath, { bigint: true }).catch(() => null);
  if (!stat) throw new Refusal("No such file. find_files gives full paths.");
  if (stat.isSymbolicLink()) throw new Refusal("That is a link: links are not followed.");
  if (!stat.isFile()) throw new Refusal("That is a folder, not a file.");
  if (stat.size > BigInt(MAX_READ_BYTES)) throw new Refusal("The file is over 2 MB: too big to read.");
  const real = await realpath(filePath).catch(() => null);
  if (!real || real.toLowerCase() !== filePath.toLowerCase()) throw new Refusal("The path goes through a link or junction: it is not followed.");
  const bytes = await readAtMost(filePath, MAX_READ_BYTES, stat.ino);
  if (!bytes) throw new Refusal("The file is over 2 MB: too big to read.");
  let text: string | null;
  if (kind.kind === "text") {
    const decoded = decodeText(bytes);
    if (decoded === null) throw new Refusal("That file does not hold plain text.");
    text = tidyText(decoded);
  } else {
    // Only what fits is pulled out of a document.
    text = officeText(kind.kind, bytes, TOOL_TEXT_CAP);
    if (text === null) throw new Refusal("Couldn't read the text in that file: it may be damaged, password-protected or not really that type.");
  }
  if (text === "") return `${fileLabel(filePath)}: the file has no text.`;
  const size = kind.kind === "text" ? `${text.length} characters` : text.length >= TOOL_TEXT_CAP ? "the start of its text" : `${text.length} characters`;
  return `${fileLabel(filePath)}, ${size}:\n${text}`;
}

/**
 * The whole file, or null when it holds more than `max` bytes. `ino`: the file the checks above looked at; a link or
 * another file put at the path since then is refused, so what is read is what the owner was asked about.
 */
async function readAtMost(filePath: string, max: number, ino: bigint): Promise<Buffer | null> {
  const handle = await open(filePath, "r");
  try {
    const opened = await handle.stat({ bigint: true });
    // 0: the drive has no file numbers, so there is nothing to compare.
    if (ino !== 0n && opened.ino !== 0n && opened.ino !== ino) throw new Refusal("The file changed while it was being opened: nothing was read.");
    const buf = Buffer.alloc(max + 1);
    let filled = 0;
    while (filled < buf.length) {
      const { bytesRead } = await handle.read(buf, filled, buf.length - filled, filled);
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    return filled > max ? null : buf.subarray(0, filled);
  } finally {
    await handle.close();
  }
}
