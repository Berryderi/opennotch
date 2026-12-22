// Voice control's helper (resources/control-helper.ps1) as main sees it: windows, the named elements inside one,
// pointer, clicks, text, keys and window moves. Every reply field is validated like any other untrusted input
// (types, ranges, string lengths, control-type pattern), and no string from a reply is ever logged: they are
// element names, window titles and process names read from other apps.
import path from "node:path";
import {
  CONTROL_TYPE,
  HelperClient,
  isCoord,
  isRecord,
  isSize,
  type HelperEvents,
  type HelperProcess,
  type HelperTimers,
} from "../helperClient";
import type { Rect } from "../screen/displays";
import type { Point } from "../screen/point";
import type { Logger } from "../log";
import { isKeyChord, MAX_TYPE_CHARS, type KeyChord, type MouseButton } from "./steps";

export { HelperError } from "../helperClient";
export type { HelperEvents, HelperProcess, HelperTimers } from "../helperClient";

export interface UiElement {
  type: string;
  name: string;
  rect: Rect;
  enabled: boolean;
  editable: boolean;
  password: boolean;
  /** The helper cut `name` to MAX_NAME_CHARS: a risky word may lie beyond the cut, so the name proves nothing. */
  cut?: boolean;
}
export interface WindowInfo {
  hwnd: number;
  pid: number;
  process: string;
  title: string;
  rect: Rect;
  minimized: boolean;
  maximized: boolean;
  elevated: boolean;
  foreground: boolean;
}
export interface ScanReply {
  window: WindowInfo;
  elements: UiElement[];
  truncated: boolean;
  ms: number;
}
export type InputFailure = "elevated" | "blocked" | "changed" | "password" | "gone";
export type InputReply = { ok: true } | { ok: false; reason: InputFailure };

/**
 * What a click at a point would reach right now: the top-level window, and the names of the element there and of the
 * clickable things it sits in (nearest first). `cut`: one of the names was longer than the helper sends.
 */
export type HitReply = { ok: true; hwnd: number; names: string[]; cut: boolean } | { ok: false; reason: InputFailure };

/**
 * What has the keyboard in the front window. `editable`: a text field that takes typing. `page`: a whole read-only
 * document, whose name is its title rather than something a key presses.
 */
export type FocusReply = { ok: true; name: string; cut: boolean; editable: boolean; page: boolean } | { ok: false; reason: InputFailure };

/** Files and folders whose names hold every word, newest first (Windows Search; reads only). */
export type FindReply = { ok: true; items: { path: string; folder: boolean }[] } | { ok: false; reason: InputFailure };

/** The PC facts the helper reads (the rest come from Node). No serial numbers, account names or addresses. */
export const SYS_TOPICS = ["disk", "battery", "network", "volume"] as const;
export type SysTopic = (typeof SYS_TOPICS)[number];
export interface DriveFacts {
  /** "C:\" */
  name: string;
  kind: "fixed" | "removable";
  total: number;
  free: number;
}
export interface BatteryFacts {
  present: boolean;
  /** Null when Windows does not know. */
  percent: number | null;
  charging: boolean;
  /** On mains power; null when Windows does not know. */
  plugged: boolean | null;
  /** Minutes left on battery; null when unknown or plugged in. */
  minutes: number | null;
}
export interface AdapterFacts {
  name: string;
  kind: "wifi" | "ethernet" | "other";
  up: boolean;
  /** A virtual adapter (Hyper-V, VMware, VirtualBox): up without meaning the PC is online. */
  virtual: boolean;
}
export type SysInfo =
  | { topic: "disk"; drives: DriveFacts[] }
  | { topic: "battery"; battery: BatteryFacts }
  | { topic: "network"; adapters: AdapterFacts[] }
  | { topic: "volume"; volume: { level: number; muted: boolean } | null };

export type VolumeFacts = { level: number; muted: boolean } | null;
export type ThemeMode = "dark" | "light";
/** Windows keeps two switches: apps (windows and their content) and the system (taskbar, Start). */
export interface ThemeFacts {
  apps: ThemeMode;
  system: ThemeMode;
}
/** Why the helper refused a recycle or a move: these come back as values; anything else rejects. */
export type FileOpFailure = "gone" | "blocked" | "nobin" | "toobig" | "exists" | "otherdrive";
export type FileOpReply = { ok: true } | { ok: false; reason: FileOpFailure };
/** The keyboard's media keys the helper presses (the agent's media_key); nothing else goes by this command. */
export const MEDIA_KEYS = ["play_pause", "next", "previous", "mute"] as const;
export type MediaKey = (typeof MEDIA_KEYS)[number];
/** The radios the helper switches through Windows.Devices.Radios (the agent's set_radio, issue #35). */
export const RADIO_KINDS = ["wifi", "bluetooth"] as const;
export type RadioKind = (typeof RADIO_KINDS)[number];
/** A radio's state read back: on or off; null when the PC has no radio of that kind Windows lets apps switch. */
export type RadioReply = { ok: true; on: boolean | null } | { ok: false; reason: InputFailure };
/** What the helper asks Windows' media session (SMTC) to do (the agent's media, issue #35); "now" only reads. */
export const MEDIA_SESSION_OPS = ["play", "pause", "next", "previous", "now"] as const;
export type MediaSessionOp = (typeof MEDIA_SESSION_OPS)[number];
export const PLAYBACK_STATES = ["playing", "paused", "stopped", "other"] as const;
export type PlaybackState = (typeof PLAYBACK_STATES)[number];
/** The media session Windows calls current. Every string is the playing app's own (untrusted data). */
export interface NowPlaying {
  /** The app's id as Windows knows it ("Spotify.exe", "Chrome"), cut to MAX_TEXT_CHARS. */
  app: string;
  title: string;
  artist: string;
  status: PlaybackState;
}
/** done: the app took the command (false when it refused, e.g. pause while paused). now: null when nothing plays. */
export interface MediaSessionReply {
  done: boolean;
  now: NowPlaying | null;
}
/** What the helper does to the session itself (the agent's lock_pc and power sleep); restart and shut down are not its. */
export const POWER_OPS = ["lock", "sleep"] as const;
export type PowerOp = (typeof POWER_OPS)[number];

export interface ControlHelperPort {
  windows(): Promise<WindowInfo[]>;
  scan(hwnd: number): Promise<ScanReply>;
  pointer(): Promise<Point>;
  /** Reads only: asked right before a click, so the risky-name rule sees what is really there by then. */
  hit(at: Point): Promise<HitReply>;
  focused(): Promise<FocusReply>;
  find(words: string[]): Promise<FindReply>;
  /** Moves the pointer there, then clicks, only while the window at the point is `expectHwnd` ("changed" otherwise). */
  click(at: Point, button: MouseButton, expectHwnd: number): Promise<InputReply>;
  scroll(at: Point | null, notches: number): Promise<InputReply>;
  type(text: string, expectHwnd: number): Promise<InputReply>;
  keys(chord: KeyChord, expectHwnd: number | null): Promise<InputReply>;
  focus(hwnd: number): Promise<InputReply>;
  windowOp(hwnd: number, op: "close" | "minimize" | "maximize" | "restore"): Promise<InputReply>;
  moveWindow(hwnd: number, to: Rect): Promise<InputReply>;
}

/** The helper cuts window titles and process names to this many characters; a longer one is a malformed reply. */
export const MAX_TEXT_CHARS = 80;
/** The same for element names (scan and hit): long link and video titles fit, so they are not cut (and risky) by default. */
export const MAX_NAME_CHARS = 200;
/** A path from a file search: longer ones are left out by the helper. */
export const MAX_PATH_CHARS = 400;
export const MAX_FIND_ITEMS = 20;
const FIND_WORD = /^[a-z0-9]{2,30}$/;
const MAX_FIND_WORDS = 4;
/** Most elements in one scan reply (the helper stops at the same number). */
export const MAX_ELEMENTS = 200;
/** Most windows in one reply. */
export const MAX_WINDOWS = 100;
/** Most names in one hit-test reply (the helper stops at the same number). */
export const MAX_HIT_NAMES = 8;
/** More wheel notches than this in one command is a bug, not a scroll. */
export const MAX_NOTCHES = 100;
/** A window handle is a positive 32-bit-significant number. */
const MAX_HWND = 0xffff_ffff;
const MAX_PID = 0x7fff_ffff;
/** Window sides the helper accepts when moving a window. */
const MAX_WINDOW_SIDE = 20_000;

/** Defaults for the three timeouts (ms): a quick command, an element scan (UI Automation can be slow), the C# compile. */
export const CONTROL_HELPER_TIMEOUT_MS = 3000;
export const CONTROL_SCAN_TIMEOUT_MS = 10_000;
export const CONTROL_HELPER_START_TIMEOUT_MS = 20_000;
/** A recycle or a move: the helper adds up a folder's size first, and the Shell can take a while on a big one. */
export const CONTROL_FILE_TIMEOUT_MS = 60_000;

/** The failure words this helper sends. */
const FAILURES: readonly string[] = ["elevated", "blocked", "changed", "password", "gone", "nobin", "toobig", "exists", "otherdrive", "error", "bad"];
/** The ones that are a refusal on purpose and come back as `{ ok: false }` instead of rejecting. */
const REFUSALS: readonly string[] = ["elevated", "blocked", "changed", "password", "gone"];
/** The same for a recycle or a move. */
const FILE_REFUSALS: readonly string[] = ["gone", "blocked", "nobin", "toobig", "exists", "otherdrive"];
/** A local absolute path: a drive letter, then the rest (network and device paths never reach the helper). */
const LOCAL_PATH = /^[A-Za-z]:\\/;

const BUTTONS: readonly string[] = ["left", "right", "double"];
const OPS: readonly string[] = ["close", "minimize", "maximize", "restore"];

// Control characters have no place in typed text: a newline would press Enter, which only `keys` may do.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;

/** Where main finds the helper script at runtime, relative to the app's own path. */
export function controlHelperScript(appPath: string): string {
  return path.join(appPath, "resources", "control-helper.ps1");
}

// ---------- reply validation ----------

const flag = (v: unknown): v is boolean => typeof v === "boolean";
const text = (v: unknown): v is string => typeof v === "string" && v.length <= MAX_TEXT_CHARS;
const elementName = (v: unknown): v is string => typeof v === "string" && v.length <= MAX_NAME_CHARS;

function parseRect(raw: unknown): Rect | null {
  const r = isRecord(raw);
  if (!r || !isCoord(r.x) || !isCoord(r.y) || !isSize(r.w) || !isSize(r.h)) return null;
  return { x: r.x, y: r.y, w: r.w, h: r.h };
}

export function parseWindowInfo(raw: unknown): WindowInfo | null {
  const e = isRecord(raw);
  if (!e) return null;
  const rect = parseRect(e.rect);
  if (
    !rect ||
    !Number.isSafeInteger(e.hwnd) ||
    (e.hwnd as number) <= 0 ||
    (e.hwnd as number) > MAX_HWND ||
    !Number.isSafeInteger(e.pid) ||
    (e.pid as number) < 0 ||
    (e.pid as number) > MAX_PID ||
    !text(e.process) ||
    !text(e.title) ||
    !flag(e.minimized) ||
    !flag(e.maximized) ||
    !flag(e.elevated) ||
    !flag(e.foreground)
  )
    return null;
  return {
    hwnd: e.hwnd as number,
    pid: e.pid as number,
    process: e.process,
    title: e.title,
    rect,
    minimized: e.minimized,
    maximized: e.maximized,
    elevated: e.elevated,
    foreground: e.foreground,
  };
}

export function parseWindows(raw: unknown): WindowInfo[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_WINDOWS) return null;
  const windows: WindowInfo[] = [];
  for (const entry of raw) {
    const window = parseWindowInfo(entry);
    if (!window) return null;
    windows.push(window);
  }
  return windows;
}

export function parseElements(raw: unknown): UiElement[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_ELEMENTS) return null;
  const elements: UiElement[] = [];
  for (const entry of raw) {
    const e = isRecord(entry);
    const rect = e ? parseRect(e.rect) : null;
    if (!e || !rect || typeof e.type !== "string" || !CONTROL_TYPE.test(e.type) || !elementName(e.name) || !flag(e.enabled) || !flag(e.editable) || !flag(e.password) || (e.cut !== undefined && !flag(e.cut))) return null;
    elements.push({ type: e.type, name: e.name, rect, enabled: e.enabled, editable: e.editable, password: e.password, cut: e.cut === true });
  }
  return elements;
}

export function parseScanReply(body: Record<string, unknown>): ScanReply | null {
  const window = parseWindowInfo(body.window);
  const elements = parseElements(body.elements);
  if (!window || !elements || !flag(body.truncated) || typeof body.ms !== "number" || !Number.isFinite(body.ms) || body.ms < 0) return null;
  return { window, elements, truncated: body.truncated, ms: body.ms };
}

export function parseHit(body: Record<string, unknown>): Extract<HitReply, { ok: true }> | null {
  const { hwnd, names, cut } = body;
  if (!Number.isSafeInteger(hwnd) || (hwnd as number) <= 0 || (hwnd as number) > MAX_HWND) return null;
  if (!Array.isArray(names) || names.length > MAX_HIT_NAMES || !names.every(elementName) || !flag(cut)) return null;
  return { ok: true, hwnd: hwnd as number, names: names as string[], cut };
}

export function parseFocus(body: Record<string, unknown>): Extract<FocusReply, { ok: true }> | null {
  const { name, cut, editable, page } = body;
  if (!elementName(name) || !flag(cut) || !flag(editable) || !flag(page)) return null;
  return { ok: true, name, cut, editable, page };
}

export function parseFind(body: Record<string, unknown>): Extract<FindReply, { ok: true }> | null {
  const { items } = body;
  if (!Array.isArray(items) || items.length > MAX_FIND_ITEMS) return null;
  const out: { path: string; folder: boolean }[] = [];
  for (const it of items as unknown[]) {
    const e = it as Record<string, unknown> | null;
    if (!e || typeof e.path !== "string" || e.path.length === 0 || e.path.length > MAX_PATH_CHARS || !flag(e.folder)) return null;
    out.push({ path: e.path, folder: e.folder });
  }
  return { ok: true, items: out };
}

/** Most drives and adapters in one sysinfo reply (the helper stops at the same numbers). */
export const MAX_DRIVES = 26;
export const MAX_ADAPTERS = 32;
const DRIVE_NAME = /^[A-Z]:\\$/;
const bytes = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const intIn = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
/** Longer than any battery: a week of minutes. */
const MAX_BATTERY_MINUTES = 7 * 24 * 60;

function parseDrives(raw: unknown): DriveFacts[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_DRIVES) return null;
  const out: DriveFacts[] = [];
  for (const entry of raw) {
    const d = isRecord(entry);
    if (!d || typeof d.name !== "string" || !DRIVE_NAME.test(d.name) || (d.kind !== "fixed" && d.kind !== "removable")) return null;
    if (!bytes(d.total) || !bytes(d.free) || d.free > d.total) return null;
    out.push({ name: d.name, kind: d.kind, total: d.total, free: d.free });
  }
  return out;
}

function parseBattery(raw: unknown): BatteryFacts | null {
  const b = isRecord(raw);
  if (!b || !flag(b.present) || !flag(b.charging)) return null;
  if (b.percent !== null && !intIn(b.percent, 0, 100)) return null;
  if (b.plugged !== null && !flag(b.plugged)) return null;
  if (b.minutes !== null && !intIn(b.minutes, 0, MAX_BATTERY_MINUTES)) return null;
  return { present: b.present, percent: b.percent as number | null, charging: b.charging, plugged: b.plugged as boolean | null, minutes: b.minutes as number | null };
}

function parseAdapters(raw: unknown): AdapterFacts[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_ADAPTERS) return null;
  const out: AdapterFacts[] = [];
  for (const entry of raw) {
    const a = isRecord(entry);
    if (!a || !text(a.name) || (a.kind !== "wifi" && a.kind !== "ethernet" && a.kind !== "other") || !flag(a.up) || !flag(a.virtual)) return null;
    out.push({ name: a.name, kind: a.kind, up: a.up, virtual: a.virtual });
  }
  return out;
}

export function parseSysInfo(topic: SysTopic, body: Record<string, unknown>): SysInfo | null {
  switch (topic) {
    case "disk": {
      const drives = parseDrives(body.drives);
      return drives && { topic, drives };
    }
    case "battery": {
      const battery = parseBattery(body.battery);
      return battery && { topic, battery };
    }
    case "network": {
      const adapters = parseAdapters(body.adapters);
      return adapters && { topic, adapters };
    }
    case "volume": {
      const volume = parseVolume(body.volume);
      return volume === undefined ? null : { topic, volume };
    }
  }
}

function parseVolume(raw: unknown): VolumeFacts | undefined {
  if (raw === null) return null;
  const v = isRecord(raw);
  if (!v || !intIn(v.level, 0, 100) || !flag(v.muted)) return undefined;
  return { level: v.level, muted: v.muted };
}

const themeMode = (v: unknown): v is ThemeMode => v === "dark" || v === "light";

export function parseTheme(raw: unknown): ThemeFacts | null {
  const t = isRecord(raw);
  return t && themeMode(t.apps) && themeMode(t.system) ? { apps: t.apps, system: t.system } : null;
}

/** The brightness percent, null where Windows can't set it, undefined for a malformed reply. */
export function parseBrightness(raw: unknown): number | null | undefined {
  if (raw === null) return null;
  const b = isRecord(raw);
  return b && intIn(b.level, 0, 100) ? b.level : undefined;
}

/** A radio read back: true/false, null (no such radio), undefined for a malformed reply. */
export function parseRadio(raw: unknown): boolean | null | undefined {
  if (raw === null) return null;
  const r = isRecord(raw);
  return r && flag(r.on) ? r.on : undefined;
}

/** The media session's reply, or null when it is malformed. */
export function parseMediaSession(body: Record<string, unknown>): MediaSessionReply | null {
  if (!flag(body.done)) return null;
  if (body.media === null) return { done: body.done, now: null };
  const m = isRecord(body.media);
  if (!m || !text(m.app) || !elementName(m.title) || !elementName(m.artist) || !(PLAYBACK_STATES as readonly unknown[]).includes(m.status)) return null;
  return { done: body.done, now: { app: m.app, title: m.title, artist: m.artist, status: m.status as PlaybackState } };
}

export function parsePoint(body: Record<string, unknown>): Point | null {
  return isCoord(body.x) && isCoord(body.y) ? { x: body.x, y: body.y } : null;
}

// ---------- request lines ----------

function int(v: number): string {
  if (!Number.isFinite(v)) throw new RangeError(`control helper: not a coordinate: ${v}`);
  // String(-0) is "0": fine for the helper's int.Parse.
  return String(Math.round(v));
}

function hwndArg(hwnd: number): string {
  if (!Number.isSafeInteger(hwnd) || hwnd <= 0 || hwnd > MAX_HWND) throw new RangeError(`control helper: not a window handle: ${hwnd}`);
  return String(hwnd);
}

function buttonArg(button: MouseButton): MouseButton {
  if (!BUTTONS.includes(button)) throw new RangeError("control helper: unknown mouse button");
  return button;
}

/** A percent, or "-" for "leave it". */
function percentArg(level: number | null): string {
  if (level === null) return "-";
  if (!Number.isInteger(level) || level < 0 || level > 100) throw new RangeError("control helper: not a percent");
  return String(level);
}

/** A local absolute path as base64 UTF-8: spaces and other letters stay out of the line protocol. */
function pathArg(p: string): string {
  if (p.length < 4 || p.length > MAX_PATH_CHARS || !LOCAL_PATH.test(p) || CONTROL_CHARS.test(p)) throw new RangeError("control helper: not a local path");
  return Buffer.from(p, "utf8").toString("base64");
}

export type ControlRequest =
  | { cmd: "wins" }
  | { cmd: "scan"; hwnd: number }
  | { cmd: "pos" }
  | { cmd: "hit"; at: Point }
  | { cmd: "focused" }
  | { cmd: "find"; words: string[] }
  | { cmd: "sysinfo"; topic: SysTopic }
  | { cmd: "click"; at: Point; button: MouseButton; hwnd: number }
  | { cmd: "scroll"; at: Point | null; notches: number }
  | { cmd: "type"; text: string; hwnd: number }
  | { cmd: "keys"; chord: KeyChord; hwnd: number | null }
  | { cmd: "focus"; hwnd: number }
  | { cmd: "winop"; hwnd: number; op: "close" | "minimize" | "maximize" | "restore" }
  | { cmd: "movewin"; hwnd: number; to: Rect }
  | { cmd: "setvolume"; level: number | null; mute: boolean | null }
  | { cmd: "brightness"; level: number | null }
  | { cmd: "theme"; mode: ThemeMode | null }
  | { cmd: "elevated" }
  | { cmd: "recycle"; path: string }
  | { cmd: "move"; from: string; to: string }
  | { cmd: "media"; key: MediaKey }
  | { cmd: "power"; op: PowerOp }
  | { cmd: "radio"; kind: RadioKind; on: boolean | null }
  | { cmd: "smtc"; op: MediaSessionOp };

/** The line the helper reads for a request. Throws RangeError for anything that is not a valid argument. */
export function controlRequestLine(id: number, req: ControlRequest): string {
  switch (req.cmd) {
    case "wins":
    case "pos":
    case "focused":
      return `${id} ${req.cmd}`;
    case "scan":
      return `${id} scan ${hwndArg(req.hwnd)}`;
    case "hit":
      return `${id} hit ${int(req.at.x)} ${int(req.at.y)}`;
    case "find":
      // Plain lower-case words only: they become a Windows Search query in the helper (which checks them again).
      if (req.words.length === 0 || req.words.length > MAX_FIND_WORDS || !req.words.every((w) => FIND_WORD.test(w))) throw new RangeError("control helper: bad search words");
      return `${id} find ${req.words.join(" ")}`;
    case "sysinfo":
      if (!(SYS_TOPICS as readonly string[]).includes(req.topic)) throw new RangeError("control helper: unknown sysinfo topic");
      return `${id} sysinfo ${req.topic}`;
    case "click":
      return `${id} click ${int(req.at.x)} ${int(req.at.y)} ${buttonArg(req.button)} ${hwndArg(req.hwnd)}`;
    case "scroll": {
      if (!Number.isInteger(req.notches) || req.notches === 0 || Math.abs(req.notches) > MAX_NOTCHES) throw new RangeError(`control helper: bad notch count ${req.notches}`);
      return req.at ? `${id} scroll ${int(req.at.x)} ${int(req.at.y)} ${req.notches}` : `${id} scroll - ${req.notches}`;
    }
    case "type": {
      if (req.text.length === 0 || req.text.length > MAX_TYPE_CHARS || CONTROL_CHARS.test(req.text)) throw new RangeError("control helper: text can't be typed");
      // Base64 keeps spaces, quotes and non-ASCII letters out of the line protocol.
      return `${id} type ${Buffer.from(req.text, "utf8").toString("base64")} ${hwndArg(req.hwnd)}`;
    }
    case "keys": {
      if (!isKeyChord(req.chord)) throw new RangeError("control helper: not an allowed key chord");
      return `${id} keys ${req.chord} ${req.hwnd === null ? "-" : hwndArg(req.hwnd)}`;
    }
    case "focus":
      return `${id} focus ${hwndArg(req.hwnd)}`;
    case "winop":
      if (!OPS.includes(req.op)) throw new RangeError("control helper: unknown window operation");
      return `${id} winop ${hwndArg(req.hwnd)} ${req.op}`;
    case "movewin": {
      const { x, y, w, h } = req.to;
      if (!(w >= 1 && h >= 1 && w <= MAX_WINDOW_SIDE && h <= MAX_WINDOW_SIDE)) throw new RangeError("control helper: bad window size");
      return `${id} movewin ${hwndArg(req.hwnd)} ${int(x)} ${int(y)} ${int(w)} ${int(h)}`;
    }
    case "setvolume":
      if (req.level === null && req.mute === null) throw new RangeError("control helper: a volume change needs a level or mute");
      return `${id} setvolume ${percentArg(req.level)} ${req.mute === null ? "-" : req.mute ? "on" : "off"}`;
    case "brightness":
      return `${id} brightness ${percentArg(req.level)}`;
    case "theme":
      if (req.mode !== null && !themeMode(req.mode)) throw new RangeError("control helper: unknown theme");
      return `${id} theme ${req.mode ?? "-"}`;
    case "elevated":
      return `${id} elevated`;
    case "recycle":
      return `${id} recycle ${pathArg(req.path)}`;
    case "move":
      return `${id} move ${pathArg(req.from)} ${pathArg(req.to)}`;
    case "media":
      if (!(MEDIA_KEYS as readonly string[]).includes(req.key)) throw new RangeError("control helper: not a media key");
      return `${id} media ${req.key}`;
    case "power":
      if (!(POWER_OPS as readonly string[]).includes(req.op)) throw new RangeError("control helper: not a power operation");
      return `${id} power ${req.op}`;
    case "radio":
      if (!(RADIO_KINDS as readonly string[]).includes(req.kind)) throw new RangeError("control helper: not a radio");
      if (req.on !== null && typeof req.on !== "boolean") throw new RangeError("control helper: a radio is on or off");
      return `${id} radio ${req.kind} ${req.on === null ? "-" : req.on ? "on" : "off"}`;
    case "smtc":
      if (!(MEDIA_SESSION_OPS as readonly string[]).includes(req.op)) throw new RangeError("control helper: not a media session command");
      return `${id} smtc ${req.op}`;
  }
}

// ---------- the client ----------

export interface ControlHelperTimeouts {
  /** A quick command (pointer, input, window changes). */
  timeoutMs: number;
  /** `windows` and `scan`: UI Automation can take seconds on a busy window. */
  scanTimeoutMs: number;
  /** The C# compile at start. */
  startTimeoutMs: number;
}

const DEFAULT_TIMEOUTS: ControlHelperTimeouts = {
  timeoutMs: CONTROL_HELPER_TIMEOUT_MS,
  scanTimeoutMs: CONTROL_SCAN_TIMEOUT_MS,
  startTimeoutMs: CONTROL_HELPER_START_TIMEOUT_MS,
};

/** One helper process for one voice session: `start`, requests, then `stop`. Not restarted: the controller decides. */
export class ControlHelper implements ControlHelperPort {
  private readonly client: HelperClient;
  private asked = 0;

  constructor(
    spawn: () => HelperProcess,
    log: Logger,
    events: HelperEvents,
    timers: HelperTimers,
    private readonly timeouts: ControlHelperTimeouts = DEFAULT_TIMEOUTS,
  ) {
    this.client = new HelperClient({
      spawn,
      log,
      events,
      timers,
      timeoutMs: timeouts.timeoutMs,
      startTimeoutMs: timeouts.startTimeoutMs,
      failures: FAILURES,
      logPrefix: "control_helper",
      label: "control helper",
    });
  }

  /** Resolves once the helper says it is ready (it compiles its C# first). */
  start(): Promise<void> {
    return this.client.start();
  }

  /** Ends the session: pending requests reject as "stopped", the process is killed, and no exit is reported. */
  stop(): void {
    this.client.stop();
  }

  windows(): Promise<WindowInfo[]> {
    return this.ask({ cmd: "wins" }, this.timeouts.scanTimeoutMs).then((body) => parseWindows(body.windows) ?? this.client.invalid());
  }

  scan(hwnd: number): Promise<ScanReply> {
    return this.ask({ cmd: "scan", hwnd }, this.timeouts.scanTimeoutMs).then((body) => parseScanReply(body) ?? this.client.invalid());
  }

  pointer(): Promise<Point> {
    return this.ask({ cmd: "pos" }).then((body) => parsePoint(body) ?? this.client.invalid());
  }

  hit(at: Point): Promise<HitReply> {
    return this.ask({ cmd: "hit", at }, this.timeouts.scanTimeoutMs).then(
      (body): HitReply => parseHit(body) ?? this.client.invalid(),
      (err: unknown): HitReply => this.refusal(err),
    );
  }

  focused(): Promise<FocusReply> {
    return this.ask({ cmd: "focused" }, this.timeouts.scanTimeoutMs).then(
      (body): FocusReply => parseFocus(body) ?? this.client.invalid(),
      (err: unknown): FocusReply => this.refusal(err),
    );
  }

  find(words: string[]): Promise<FindReply> {
    return this.ask({ cmd: "find", words }, this.timeouts.scanTimeoutMs).then(
      (body): FindReply => parseFind(body) ?? this.client.invalid(),
      (err: unknown): FindReply => this.refusal(err),
    );
  }

  /** Reads only. Rejects (a HelperError) when the helper fails or the reply is malformed. */
  sysinfo(topic: SysTopic): Promise<SysInfo> {
    return this.ask({ cmd: "sysinfo", topic }, this.timeouts.scanTimeoutMs).then((body) => parseSysInfo(topic, body) ?? this.client.invalid());
  }

  click(at: Point, button: MouseButton, expectHwnd: number): Promise<InputReply> {
    return this.input({ cmd: "click", at, button, hwnd: expectHwnd });
  }

  scroll(at: Point | null, notches: number): Promise<InputReply> {
    return this.input({ cmd: "scroll", at, notches });
  }

  type(text: string, expectHwnd: number): Promise<InputReply> {
    return this.input({ cmd: "type", text, hwnd: expectHwnd });
  }

  keys(chord: KeyChord, expectHwnd: number | null): Promise<InputReply> {
    return this.input({ cmd: "keys", chord, hwnd: expectHwnd });
  }

  focus(hwnd: number): Promise<InputReply> {
    return this.input({ cmd: "focus", hwnd });
  }

  /** Presses one of the keyboard's media keys: Windows sends it to whatever plays, so no window is checked. */
  media(key: MediaKey): Promise<InputReply> {
    return this.input({ cmd: "media", key });
  }

  /** Locks the session, or puts the PC to sleep half a second after answering (so the answer gets out first). */
  power(op: PowerOp): Promise<InputReply> {
    this.asked++; // before the answer: Windows' lock event can come first
    return this.input({ cmd: "power", op }).then((reply) => {
      if (!reply.ok) this.asked--;
      return reply;
    });
  }

  /** How often this session was asked to lock or sleep the PC and Windows did not refuse. */
  get powerAsked(): number {
    return this.asked;
  }

  /**
   * Switches (on) or reads (null) the PC's first radio of that kind, and answers its state read back after the change.
   * "blocked": Windows refused (radio access off in Privacy settings, or the switch failed).
   */
  radio(kind: RadioKind, on: boolean | null): Promise<RadioReply> {
    return this.ask({ cmd: "radio", kind, on }, this.timeouts.scanTimeoutMs).then(
      (body): RadioReply => {
        const read = parseRadio(body.radio);
        return read === undefined ? this.client.invalid() : { ok: true, on: read };
      },
      (err: unknown): RadioReply => this.refusal(err),
    );
  }

  /** Plays, pauses or skips in the current media session (or only reads it), then answers what it shows. */
  mediaSession(op: MediaSessionOp): Promise<MediaSessionReply> {
    return this.ask({ cmd: "smtc", op }, this.timeouts.scanTimeoutMs).then((body) => parseMediaSession(body) ?? this.client.invalid());
  }

  windowOp(hwnd: number, op: "close" | "minimize" | "maximize" | "restore"): Promise<InputReply> {
    return this.input({ cmd: "winop", hwnd, op });
  }

  moveWindow(hwnd: number, to: Rect): Promise<InputReply> {
    return this.input({ cmd: "movewin", hwnd, to });
  }

  /** Sets the default speakers' level and/or mute; answers the volume read back after the change (null: no speakers). */
  setVolume(level: number | null, mute: boolean | null): Promise<VolumeFacts> {
    return this.ask({ cmd: "setvolume", level, mute }, this.timeouts.scanTimeoutMs).then((body) => {
      const volume = parseVolume(body.volume);
      return volume === undefined ? this.client.invalid() : volume;
    });
  }

  /** Sets (level) or reads (null) the screen brightness; null back where Windows can't set it (most desktop monitors). */
  brightness(level: number | null): Promise<number | null> {
    return this.ask({ cmd: "brightness", level }, this.timeouts.scanTimeoutMs).then((body) => {
      const read = parseBrightness(body.brightness);
      return read === undefined ? this.client.invalid() : read;
    });
  }

  /** Sets (mode) or reads (null) the per-user dark/light setting; answers what it reads back. */
  theme(mode: ThemeMode | null): Promise<ThemeFacts> {
    return this.ask({ cmd: "theme", mode }, this.timeouts.scanTimeoutMs).then((body) => parseTheme(body.theme) ?? this.client.invalid());
  }

  /** Whether the helper, so the launcher that started it, runs as administrator (or its level can't be read). */
  elevated(): Promise<boolean> {
    return this.ask({ cmd: "elevated" }).then((body) => (flag(body.elevated) ? body.elevated : this.client.invalid()));
  }

  /** Sends one file or folder to the Recycle Bin through the Shell, only where it can be restored from there. */
  recycle(filePath: string): Promise<FileOpReply> {
    return this.fileOp({ cmd: "recycle", path: filePath });
  }

  /** Moves or renames one file or folder; never replaces anything at `to`. */
  move(from: string, to: string): Promise<FileOpReply> {
    return this.fileOp({ cmd: "move", from, to });
  }

  private fileOp(req: ControlRequest): Promise<FileOpReply> {
    return this.ask(req, CONTROL_FILE_TIMEOUT_MS).then(
      (): FileOpReply => ({ ok: true }),
      (err: unknown): FileOpReply => {
        const reason = (err as { reason?: unknown } | null)?.reason;
        if (typeof reason === "string" && FILE_REFUSALS.includes(reason)) return { ok: false, reason: reason as FileOpFailure };
        throw err;
      },
    );
  }

  private ask(req: ControlRequest, timeoutMs?: number): Promise<Record<string, unknown>> {
    return this.client.request((id) => controlRequestLine(id, req), timeoutMs);
  }

  /** A refusal on purpose comes back as `{ ok: false }`; anything else that fails rejects. */
  private input(req: ControlRequest): Promise<InputReply> {
    return this.ask(req).then(
      (): InputReply => ({ ok: true }),
      (err: unknown): InputReply => this.refusal(err),
    );
  }

  private refusal(err: unknown): { ok: false; reason: InputFailure } {
    const reason = (err as { reason?: unknown } | null)?.reason;
    if (typeof reason === "string" && REFUSALS.includes(reason)) return { ok: false, reason: reason as InputFailure };
    throw err;
  }
}
