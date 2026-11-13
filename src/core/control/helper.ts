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
import type { Rect } from "../gaze/displays";
import type { Point } from "../gaze/pointer";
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

/** Files and folders whose names hold every word, newest first (Windows Search; reads only). */
export type FindReply = { ok: true; items: { path: string; folder: boolean }[] } | { ok: false; reason: InputFailure };

export interface ControlHelperPort {
  windows(): Promise<WindowInfo[]>;
  scan(hwnd: number): Promise<ScanReply>;
  pointer(): Promise<Point>;
  /** Reads only: asked right before a click, so the risky-name rule sees what is really there by then. */
  hit(at: Point): Promise<HitReply>;
  find(words: string[]): Promise<FindReply>;
  /** Moves the pointer there, then clicks, only while the window at the point is `expectHwnd` ("changed" otherwise). */
  click(at: Point, button: MouseButton, expectHwnd: number): Promise<InputReply>;
  clickHere(button: MouseButton): Promise<InputReply>;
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

/** The failure words this helper sends. */
const FAILURES: readonly string[] = ["elevated", "blocked", "changed", "password", "gone", "error", "bad"];
/** The ones that are a refusal on purpose and come back as `{ ok: false }` instead of rejecting. */
const REFUSALS: readonly string[] = ["elevated", "blocked", "changed", "password", "gone"];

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

export type ControlRequest =
  | { cmd: "wins" }
  | { cmd: "scan"; hwnd: number }
  | { cmd: "pos" }
  | { cmd: "hit"; at: Point }
  | { cmd: "find"; words: string[] }
  | { cmd: "click"; at: Point; button: MouseButton; hwnd: number }
  | { cmd: "clickhere"; button: MouseButton }
  | { cmd: "scroll"; at: Point | null; notches: number }
  | { cmd: "type"; text: string; hwnd: number }
  | { cmd: "keys"; chord: KeyChord; hwnd: number | null }
  | { cmd: "focus"; hwnd: number }
  | { cmd: "winop"; hwnd: number; op: "close" | "minimize" | "maximize" | "restore" }
  | { cmd: "movewin"; hwnd: number; to: Rect };

/** The line the helper reads for a request. Throws RangeError for anything that is not a valid argument. */
export function controlRequestLine(id: number, req: ControlRequest): string {
  switch (req.cmd) {
    case "wins":
    case "pos":
      return `${id} ${req.cmd}`;
    case "scan":
      return `${id} scan ${hwndArg(req.hwnd)}`;
    case "hit":
      return `${id} hit ${int(req.at.x)} ${int(req.at.y)}`;
    case "find":
      // Plain lower-case words only: they become a Windows Search query in the helper (which checks them again).
      if (req.words.length === 0 || req.words.length > MAX_FIND_WORDS || !req.words.every((w) => FIND_WORD.test(w))) throw new RangeError("control helper: bad search words");
      return `${id} find ${req.words.join(" ")}`;
    case "click":
      return `${id} click ${int(req.at.x)} ${int(req.at.y)} ${buttonArg(req.button)} ${hwndArg(req.hwnd)}`;
    case "clickhere":
      return `${id} clickhere ${buttonArg(req.button)}`;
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

  find(words: string[]): Promise<FindReply> {
    return this.ask({ cmd: "find", words }, this.timeouts.scanTimeoutMs).then(
      (body): FindReply => parseFind(body) ?? this.client.invalid(),
      (err: unknown): FindReply => this.refusal(err),
    );
  }

  click(at: Point, button: MouseButton, expectHwnd: number): Promise<InputReply> {
    return this.input({ cmd: "click", at, button, hwnd: expectHwnd });
  }

  clickHere(button: MouseButton): Promise<InputReply> {
    return this.input({ cmd: "clickhere", button });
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

  windowOp(hwnd: number, op: "close" | "minimize" | "maximize" | "restore"): Promise<InputReply> {
    return this.input({ cmd: "winop", hwnd, op });
  }

  moveWindow(hwnd: number, to: Rect): Promise<InputReply> {
    return this.input({ cmd: "movewin", hwnd, to });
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
