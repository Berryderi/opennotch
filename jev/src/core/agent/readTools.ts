// The PC agent's read tools, the pure part: argument
// checks against the tool list, which files may be read, and how what was read is worded for the local model, cut
// to fit its context. The glue that asks Windows is src/control/agentReadTools.ts. Everything here is text for the
// model only: none of it is ever logged.
import { mayList } from "../catalog/chromePages";
import { fuzzyScore, KIND_PREFIX } from "../fuzzy";
import { centre } from "../screen/displays";
import { isRecord } from "../helperClient";
import { FUZZY_MIN } from "../resolver";
import type { Entry, EntryKind } from "../types";
import { openablePath } from "../control/files";
import type { AdapterFacts, BatteryFacts, DriveFacts, ScanReply, WindowInfo } from "../control/helper";
import type { ScreenInfo } from "../control/screens";
import type { ToolSpec } from "./tools";

/** The most characters one tool result may hand the model: about 1000 tokens, so a few results fit qwen3:8b's context. */
export const TOOL_TEXT_CAP = 4000;

/** A picture a tool hands the model (look_at_screen): base64, in memory only, never written to disk or logged. */
export interface ToolImage {
  mediaType: "image/jpeg" | "image/png";
  base64: string;
}

export type ToolResult = { ok: true; text: string; image?: ToolImage } | { ok: false; reason: string };
/** What the agent loop calls. `args` is the model's JSON, unchecked. */
export type ToolRunner = (name: string, args: unknown) => Promise<ToolResult>;

/** The tools src/control/agentReadTools.ts runs. */
export const READ_TOOL_NAMES = ["system_info", "list_windows", "find_apps", "find_files", "read_file", "read_screen"] as const;
export type ReadToolName = (typeof READ_TOOL_NAMES)[number];

/** Cuts `text` to `cap` characters, saying how much was left out. */
export function capText(text: string, cap = TOOL_TEXT_CAP): string {
  if (text.length <= cap) return text;
  // The note's own length depends on the number in it: reserve room for the longest it can be.
  const room = cap - `\n… (cut; ${text.length} more characters)`.length;
  const kept = text.slice(0, Math.max(0, room));
  return `${kept}\n… (cut; ${text.length - kept.length} more characters)`;
}

/** Window titles, element names and file text can hold line breaks and tabs: one line each in a list. */
function oneLine(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim();
}

// ---------- arguments ----------

interface ParamSchema {
  type?: string;
  enum?: readonly unknown[];
  /** For text: the fewest characters once spaces at the ends are taken off (an empty window title is not a title). */
  minLength?: number;
  minimum?: number;
  maximum?: number;
  /** For a list (zip_files' paths): what each item is, and how many there may be. */
  items?: ParamSchema;
  minItems?: number;
  maxItems?: number;
}
/** Long enough for any real argument name; the model's own text is echoed back cut to this. */
const MAX_ECHO = 40;

/**
 * The model's arguments checked against the tool's schema in tools.ts: an object, no unknown names, every required
 * one there, each the right type and on its list or in its range. A null counts as left out (small models send
 * them for optional arguments). The reason is worded for the model to correct its call.
 */
export function checkArgs(spec: ToolSpec, raw: unknown): { ok: true; args: Record<string, unknown> } | { ok: false; reason: string } {
  const given = isRecord(raw);
  if (!given) return { ok: false, reason: `${spec.name} takes an object of arguments.` };
  const props = spec.params.properties as Record<string, ParamSchema>;
  const args: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(given)) {
    if (!Object.prototype.hasOwnProperty.call(props, key)) return { ok: false, reason: `${spec.name} has no argument "${key.slice(0, MAX_ECHO)}".` };
    if (value === null) continue;
    const schema = props[key]!;
    if (!fitsSchema(value, schema)) return { ok: false, reason: `${spec.name}: "${key}" must be ${describeSchema(schema)}.` };
    args[key] = value;
  }
  for (const key of spec.params.required) if (args[key] === undefined) return { ok: false, reason: `${spec.name} needs "${key}".` };
  return { ok: true, args };
}

/** Fails closed: a schema type this check does not know (number, object, none) refuses every value. */
function fitsSchema(value: unknown, s: ParamSchema): boolean {
  if (s.type === "array") {
    // A list of known items only: an item schema this check does not know refuses every item.
    if (!Array.isArray(value) || value.length < (s.minItems ?? 0) || (s.maxItems !== undefined && value.length > s.maxItems)) return false;
    return value.every((item) => fitsSchema(item, s.items ?? {}));
  }
  if (s.type === "string") {
    if (typeof value !== "string") return false;
    if (s.minLength !== undefined && value.trim().length < s.minLength) return false;
  } else if (s.type === "integer") {
    if (!Number.isInteger(value)) return false;
  } else if (s.type === "boolean") {
    if (typeof value !== "boolean") return false;
  } else return false;
  if (s.enum && !s.enum.includes(value)) return false;
  if (typeof value === "number" && ((s.minimum !== undefined && value < s.minimum) || (s.maximum !== undefined && value > s.maximum))) return false;
  return true;
}

function describeSchema(s: ParamSchema): string {
  if (s.type === "array") return `a list of ${s.minItems ?? 0} to ${s.maxItems ?? "any number of"} texts, none empty`;
  if (s.enum) return `one of ${s.enum.join(", ")}`;
  if (s.type === "integer") return s.minimum !== undefined && s.maximum !== undefined ? `a whole number from ${s.minimum} to ${s.maximum}` : "a whole number";
  if (s.type === "boolean") return "true or false";
  return s.minLength !== undefined ? "text that is not empty" : "text";
}

// ---------- windows and screens ----------

/** The screen holding the window's centre, or null. */
export function screenOf(win: WindowInfo, screens: readonly ScreenInfo[]): number | null {
  const c = centre(win.rect);
  const s = screens.find((sc) => c.x >= sc.bounds.x && c.x < sc.bounds.x + sc.bounds.w && c.y >= sc.bounds.y && c.y < sc.bounds.y + sc.bounds.h);
  return s?.number ?? null;
}

const appName = (win: WindowInfo): string => oneLine(win.process) || "unknown app";

/** One line per window, front first: app, title, screen and state. */
export function formatWindows(wins: readonly WindowInfo[], screens: readonly ScreenInfo[]): string {
  if (wins.length === 0) return "No open windows.";
  const lines = wins.map((w, i) => {
    const notes: string[] = [];
    const n = screenOf(w, screens);
    if (n !== null) notes.push(`screen ${n}`);
    if (w.foreground) notes.push("in front");
    if (w.minimized) notes.push("minimized");
    else if (w.maximized) notes.push("maximized");
    if (w.elevated) notes.push("admin window: can't be read or controlled");
    return `${i + 1}. ${appName(w)}: "${oneLine(w.title)}"${notes.length > 0 ? ` (${notes.join(", ")})` : ""}`;
  });
  return [`${wins.length} open window${wins.length === 1 ? "" : "s"}, front first:`, ...lines].join("\n");
}

const words = (s: string): string[] => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const ADMIN_REASON = "That is an admin window: it can't be read.";

/**
 * The window read_screen reads: with no words, the one in front (else the top one that is not minimized: the
 * launcher's own pill may be in front, and it is never listed). With words, the windows whose app and title hold
 * every word, the front one first. An admin window is refused.
 */
export function pickWindow(wins: readonly WindowInfo[], query: string): { ok: true; window: WindowInfo } | { ok: false; reason: string } {
  const wanted = words(query);
  if (wanted.length === 0) {
    const front = wins.find((w) => w.foreground && !w.minimized) ?? wins.find((w) => !w.minimized);
    if (!front) return { ok: false, reason: "No window is open." };
    return front.elevated ? { ok: false, reason: ADMIN_REASON } : { ok: true, window: front };
  }
  const matches = wins.filter((w) => {
    const hay = `${w.process} ${w.title}`.toLowerCase();
    return wanted.every((word) => hay.includes(word));
  });
  const usable = matches.filter((w) => !w.elevated);
  const pick = usable.find((w) => w.foreground) ?? usable.find((w) => !w.minimized) ?? usable[0];
  if (pick) return { ok: true, window: pick };
  return { ok: false, reason: matches.length > 0 ? ADMIN_REASON : `No open window matches "${oneLine(query).slice(0, MAX_ECHO)}". list_windows shows what is open.` };
}

/** The window, then one "type: name" line per named thing in it, in reading order. */
export function formatScreen(scan: ScanReply): string {
  const head = `Window: ${appName(scan.window)} "${oneLine(scan.window.title)}"`;
  if (scan.elements.length === 0) return `${head}: nothing named could be read in it.`;
  const lines = scan.elements.map((e) => {
    const name = oneLine(e.name);
    const notes: string[] = [];
    if (e.password) notes.push("password field");
    else if (e.editable) notes.push("text field");
    if (!e.enabled) notes.push("disabled");
    return `${e.type}: ${name ? `${name}${e.cut ? "…" : ""}` : "(no name)"}${notes.map((n) => ` (${n})`).join("")}`;
  });
  if (scan.truncated) lines.push("(more not shown)");
  return [`${head} (${scan.elements.length} named things)`, ...lines].join("\n");
}

// ---------- apps ----------

export const MAX_APP_MATCHES = 10;

/** The launcher's entries whose names match, best first (the bar's spelling matcher, without the judge model). */
export function matchApps(query: string, entries: readonly Entry[]): Entry[] {
  if (query.trim() === "") return [];
  return entries
    .filter((entry) => mayList(entry, query))
    .map((entry) => ({ entry, p: fuzzyScore(query, entry.label) }))
    .filter((m) => m.p >= FUZZY_MIN)
    .sort((a, b) => b.p - a.p)
    .slice(0, MAX_APP_MATCHES)
    .map((m) => m.entry);
}

const KIND_WORDS: Record<EntryKind, string> = { app: "app", game: "game", chrome: "Chrome profile", website: "website", folder: "folder", page: "web page" };

export function formatApps(entries: readonly Entry[]): string {
  if (entries.length === 0) return "Nothing the launcher knows matches that name.";
  const lines = entries.map((e) => `${KIND_WORDS[e.kind]}: ${oneLine(e.label.replace(KIND_PREFIX, ""))}`);
  return [`${entries.length} match${entries.length === 1 ? "" : "es"}:`, ...lines].join("\n");
}

// ---------- files ----------

/** Full paths: they are what read_file takes. */
export function formatFiles(items: readonly { path: string; folder: boolean }[]): string {
  if (items.length === 0) return "No files or folders with those words in their names.";
  return [`${items.length} found, newest first:`, ...items.map((it) => `${oneLine(it.path)}${it.folder ? " (folder)" : ""}`)].join("\n");
}

/** Biggest file read_file opens, checked on disk before reading. */
export const MAX_READ_BYTES = 2 * 1024 * 1024;

export type ReadKind = "text" | "docx" | "xlsx" | "pptx" | "odf";
const READ_KINDS: Record<string, ReadKind> = {
  txt: "text", md: "text", csv: "text", tsv: "text", log: "text",
  docx: "docx", xlsx: "xlsx", pptx: "pptx", odt: "odf", ods: "odf", odp: "odf",
};
const OLD_OFFICE = new Set(["doc", "xls", "ppt", "rtf"]);
const READABLE_TYPES = "Only text files (.txt, .md, .csv, .tsv, .log) and Word, Excel, PowerPoint or OpenDocument files can be read.";

/**
 * Whether read_file may open this path, and how. The path rules are openablePath's (a local absolute path; no network
 * path, "..", alternate stream or trailing dot or space); AppData is left out, as in the file search (app settings,
 * caches and logs that can hold sign-in tokens). Only document and plain-text types: never a program, script or
 * settings file, whatever it is called. The glue also refuses links and checks the size before reading.
 */
export function readKind(path: string): { ok: true; kind: ReadKind } | { ok: false; reason: string } {
  // `folder: true` asks openablePath for its path rules only; the type is decided here.
  if (!openablePath(path, true)) return { ok: false, reason: "Give a full local path from find_files, like C:\\Users\\...\\Essay.docx." };
  if (path.toLowerCase().includes("\\appdata\\")) return { ok: false, reason: "Files inside AppData are not read." };
  const name = path.slice(path.lastIndexOf("\\") + 1);
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  const kind = READ_KINDS[ext];
  if (kind) return { ok: true, kind };
  if (ext === "pdf") return { ok: false, reason: "Can't read PDFs yet." };
  if (OLD_OFFICE.has(ext)) return { ok: false, reason: `Can't read older Office files (.${ext}) yet. ${READABLE_TYPES}` };
  return { ok: false, reason: READABLE_TYPES };
}

/** How far into a file to look for a zero byte, the mark of a file that is not text. */
const SNIFF_BYTES = 8192;

/** A text file's contents: UTF-8 (BOM or not) or UTF-16 with a BOM. Null when it is not text. */
export function decodeText(buf: Uint8Array): string | null {
  const b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  if (b[0] === 0xff && b[1] === 0xfe) return b.subarray(2).toString("utf16le");
  if (b[0] === 0xfe && b[1] === 0xff) return Buffer.from(b.subarray(2)).swap16().toString("utf16le");
  const body = b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf ? b.subarray(3) : b;
  if (body.subarray(0, SNIFF_BYTES).includes(0)) return null;
  return new TextDecoder("utf-8").decode(body);
}

/** Windows line ends, trailing spaces and runs of blank lines take room and say nothing. */
export function tidyText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// ---------- system facts ----------

const GB = 1024 ** 3;
const gb = (n: number): string => `${(n / GB).toFixed(1)} GB`;
const percent = (part: number, whole: number): number => (whole > 0 ? Math.round((100 * part) / whole) : 0);

export function formatDisk(drives: readonly DriveFacts[]): string {
  if (drives.length === 0) return "Disk space: no drives found.";
  const lines = drives.map((d) => `${d.name.replace(/\\$/, "")} ${gb(d.free)} free of ${gb(d.total)} (${percent(d.free, d.total)}% free)${d.kind === "removable" ? " (removable)" : ""}`);
  return ["Disk space:", ...lines].join("\n");
}

export function formatMemory(total: number, free: number): string {
  const used = Math.max(0, total - free);
  return `Memory: ${gb(used)} of ${gb(total)} in use (${percent(used, total)}%), ${gb(free)} free.`;
}

export function formatBattery(b: BatteryFacts): string {
  if (!b.present) return "Battery: none (this PC runs on mains power).";
  if (b.percent === null) return "Battery: level unknown.";
  const parts = [`${b.percent}%`];
  if (b.plugged === true) parts.push("plugged in");
  if (b.plugged === false) parts.push("on battery");
  if (b.charging) parts.push("charging");
  if (b.plugged === false && b.minutes !== null) {
    const h = Math.floor(b.minutes / 60);
    const m = b.minutes % 60;
    parts.push(`about ${h > 0 ? `${h} h ${m} min` : `${m} min`} left`);
  }
  return `Battery: ${parts.join(", ")}.`;
}

/** One core's times as os.cpus() gives them (ms). */
export interface CoreTimes {
  user: number;
  nice: number;
  sys: number;
  idle: number;
  irq: number;
}

/** CPU load between two samples of every core's times, in whole percent. */
export function cpuLoadPercent(before: readonly CoreTimes[], after: readonly CoreTimes[]): number {
  let total = 0;
  let idle = 0;
  after.forEach((a, i) => {
    const b = before[i];
    if (!b) return;
    total += a.user + a.nice + a.sys + a.idle + a.irq - (b.user + b.nice + b.sys + b.idle + b.irq);
    idle += a.idle - b.idle;
  });
  return total > 0 ? Math.min(100, Math.max(0, Math.round((100 * (total - idle)) / total))) : 0;
}

export function formatCpu(load: number, cores: number): string {
  return `CPU load: ${load}% (${cores} logical cores).`;
}

const ADAPTER_KIND_WORDS: Record<AdapterFacts["kind"], string> = { wifi: "wifi", ethernet: "wired", other: "other" };

/** Real adapters first; "connected" means a real (not virtual) adapter is up. No addresses are ever read. */
export function formatNetwork(adapters: readonly AdapterFacts[]): string {
  if (adapters.length === 0) return "Network: no adapters found.";
  const ordered = [...adapters.filter((a) => !a.virtual), ...adapters.filter((a) => a.virtual)];
  const up = ordered.filter((a) => a.up && !a.virtual).map((a) => oneLine(a.name));
  const head = up.length > 0 ? `Network: connected (${up.join(", ")}).` : "Network: not connected (no network adapter is up).";
  const lines = ordered.map((a) => `${oneLine(a.name)} (${a.virtual ? "virtual" : ADAPTER_KIND_WORDS[a.kind]}): ${a.up ? "up" : "down"}`);
  return [head, ...lines].join("\n");
}

export function formatVolume(v: { level: number; muted: boolean } | null): string {
  if (!v) return "Volume: no sound output device.";
  return `Volume: ${v.level}%${v.muted ? ", muted" : ""}.`;
}

/** "Thursday, November 12, 2026 at 7:07 PM", built from parts so the wording does not change with the ICU version. */
export function formatTime(date: Date, timeZone: string = Intl.DateTimeFormat().resolvedOptions().timeZone): string {
  const parts = new Intl.DateTimeFormat("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric", hour: "numeric", minute: "2-digit", timeZone }).formatToParts(date);
  const p = (type: Intl.DateTimeFormatPartTypes): string => parts.find((x) => x.type === type)?.value ?? "";
  return `Time: ${p("weekday")}, ${p("month")} ${p("day")}, ${p("year")} at ${p("hour")}:${p("minute")} ${p("dayPeriod")} (${timeZone}).`;
}

/** Apps with open windows, front first, from the window list (a process with no window is not something the user sees). */
export function formatRunningApps(wins: readonly WindowInfo[]): string {
  const counts = new Map<string, number>();
  for (const w of wins) {
    const name = oneLine(w.process);
    if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  if (counts.size === 0) return "Running apps: none with open windows.";
  const items = [...counts].map(([name, n]) => (n > 1 ? `${name} (${n} windows)` : name));
  return `Running apps (with open windows): ${items.join(", ")}.`;
}
