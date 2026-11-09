// Gaze cursor mode's pointer helper (resources/gaze-cursor.ps1) as main sees it: one request per line on the
// helper's stdin, one JSON reply per line on its stdout, matched by id. Replies are validated like any other
// untrusted input, and nothing the helper returns is logged beyond counts: it reads other apps' UI.
import path from "node:path";
import type { Logger } from "../log";
import type { PointerReply } from "./hand";
import type { Point } from "./pointer";
import type { Clickable } from "./snap";

/** A reply with more items than this is refused (the helper stops at the same number). */
export const MAX_ITEMS = 64;
/** More wheel notches than this in one command is a bug, not a scroll. */
export const MAX_NOTCHES = 100;
/** Far beyond any real virtual desktop: a coordinate past this makes a reply malformed. */
const MAX_COORD = 1_000_000;
/** UI Automation control type names are short words ("Button", "ListItem"). */
const CONTROL_TYPE = /^[A-Za-z]{1,32}$/;
/** The only error text the helper sends: a .NET exception's type name. */
const ERROR_NAME = /^[A-Za-z0-9_.`]{1,128}$/;

export type HelperFailure = "elevated" | "blocked" | "error" | "bad";
const FAILURES: readonly string[] = ["elevated", "blocked", "error", "bad"] satisfies HelperFailure[];

export type HelperAction = { kind: "click" } | { kind: "double" } | { kind: "right" } | { kind: "scroll"; notches: number };

export type HelperRequest =
  | { cmd: "near"; at: Point; r: number }
  | { cmd: "move"; to: Point; expect: Point | null }
  | { cmd: "pos" }
  | { cmd: "act"; action: HelperAction };

export interface NearReply {
  items: Clickable[];
  /** How long the lookup took inside the helper. */
  ms: number;
}

/** An action the helper refused on purpose: an admin window under the pointer, or input blocked (the secure desktop). */
export type ActReply = { ok: true } | { ok: false; reason: "elevated" | "blocked" };

export type HelperLine =
  | { kind: "ready" }
  | { kind: "reply"; id: number; ok: true; body: Record<string, unknown> }
  | { kind: "reply"; id: number; ok: false; reason: HelperFailure; error: string | null };

/** The helper process as the client sees it: a PowerShell child in the app (src/gaze/helperProcess.ts), a fake in tests. */
export interface HelperProcess {
  write(line: string): void;
  onLine(callback: (line: string) => void): void;
  /** It ended, or never started (null code). May be called more than once. */
  onExit(callback: (code: number | null) => void): void;
  kill(): void;
}

export interface HelperEvents {
  /** The helper ended without `stop()` after it had started: the pointer can't be moved any more. */
  onExit(code: number | null): void;
}

export interface HelperTimers {
  /** Calls `fn` once after `ms`, unless the returned function is called first. */
  after(ms: number, fn: () => void): () => void;
}

/** Why a request failed: one of the helper's fixed words, or what happened on this side. */
export class HelperError extends Error {
  constructor(
    readonly reason: HelperFailure | "timeout" | "exited" | "stopped" | "invalid",
    detail?: string,
  ) {
    super(detail ? `pointer helper ${reason}: ${detail}` : `pointer helper ${reason}`);
  }
}

const record = (raw: unknown): Record<string, unknown> | null =>
  typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
const coord = (v: unknown): v is number => Number.isInteger(v) && Math.abs(v as number) <= MAX_COORD;
const size = (v: unknown): v is number => coord(v) && v > 0;

export function parseHelperLine(line: string): HelperLine | null {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }
  const r = record(raw);
  if (!r) return null;
  if (r.ready === true) return { kind: "ready" };
  if (!Number.isSafeInteger(r.id) || (r.id as number) <= 0 || typeof r.ok !== "boolean") return null;
  const id = r.id as number;
  if (r.ok) return { kind: "reply", id, ok: true, body: r };
  if (typeof r.reason !== "string" || !FAILURES.includes(r.reason)) return null;
  const error = typeof r.error === "string" && ERROR_NAME.test(r.error) ? r.error : null;
  return { kind: "reply", id, ok: false, reason: r.reason as HelperFailure, error };
}

export function parseItems(raw: unknown): Clickable[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_ITEMS) return null;
  const items: Clickable[] = [];
  for (const entry of raw) {
    const e = record(entry);
    if (!e || typeof e.t !== "string" || !CONTROL_TYPE.test(e.t) || !coord(e.x) || !coord(e.y) || !size(e.w) || !size(e.h)) return null;
    items.push({ type: e.t, rect: { x: e.x, y: e.y, w: e.w, h: e.h } });
  }
  return items;
}

export function parseNearReply(body: Record<string, unknown>): NearReply | null {
  const items = parseItems(body.items);
  if (!items || typeof body.ms !== "number" || !Number.isFinite(body.ms) || body.ms < 0) return null;
  return { items, ms: body.ms };
}

export function parsePointerReply(body: Record<string, unknown>): PointerReply | null {
  if (typeof body.moved !== "boolean" || !coord(body.x) || !coord(body.y)) return null;
  return { moved: body.moved, at: { x: body.x, y: body.y } };
}

function int(v: number): string {
  if (!Number.isFinite(v)) throw new RangeError(`pointer helper: not a coordinate: ${v}`);
  // String(-0) is "0": fine for the helper's int.Parse.
  return String(Math.round(v));
}

/** The line the helper reads for a request. Throws RangeError for a non-finite number or a bad notch count. */
export function requestLine(id: number, req: HelperRequest): string {
  switch (req.cmd) {
    case "near":
      return `${id} near ${int(req.at.x)} ${int(req.at.y)} ${int(req.r)}`;
    case "move":
      return `${id} move ${int(req.to.x)} ${int(req.to.y)} ${req.expect ? `${int(req.expect.x)} ${int(req.expect.y)}` : "-"}`;
    case "pos":
      return `${id} pos`;
    case "act": {
      const action = req.action;
      if (action.kind !== "scroll") return `${id} act ${action.kind}`;
      if (!Number.isInteger(action.notches) || Math.abs(action.notches) > MAX_NOTCHES) throw new RangeError(`pointer helper: bad notch count ${action.notches}`);
      return `${id} act scroll ${action.notches}`;
    }
  }
}

/** Where main finds the helper script at runtime, relative to the app's own path. */
export function cursorHelperScript(appPath: string): string {
  return path.join(appPath, "resources", "gaze-cursor.ps1");
}

interface Pending {
  resolve(body: Record<string, unknown>): void;
  reject(err: Error): void;
  cancelTimer(): void;
}

/** One helper process for one gaze session: `start`, requests, then `stop`. Not restarted: gaze mode decides. */
export class CursorHelper {
  private proc: HelperProcess | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private starting: { resolve(): void; reject(err: Error): void; cancelTimer(): void } | null = null;
  private stopped = false;

  constructor(
    private readonly spawn: () => HelperProcess,
    private readonly log: Logger,
    private readonly events: HelperEvents,
    private readonly timers: HelperTimers,
    private readonly timeoutMs: number,
    private readonly startTimeoutMs: number,
  ) {}

  /** Resolves once the helper says it is ready (it compiles its C# first). */
  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      let proc: HelperProcess;
      try {
        proc = this.spawn();
      } catch (err) {
        reject(new HelperError("exited", String(err)));
        return;
      }
      this.proc = proc;
      const cancelTimer = this.timers.after(this.startTimeoutMs, () => this.failStart(new HelperError("timeout")));
      this.starting = { resolve, reject, cancelTimer };
      proc.onLine((line) => this.onLine(proc, line));
      proc.onExit((code) => this.onExit(proc, code));
    });
  }

  near(at: Point, r: number): Promise<NearReply> {
    return this.request({ cmd: "near", at, r }).then((body) => parseNearReply(body) ?? this.invalid());
  }

  /** Puts the pointer at `to` only if it is still at `expect` (null: regardless). */
  move(to: Point, expect: Point | null): Promise<PointerReply> {
    return this.request({ cmd: "move", to, expect }).then((body) => parsePointerReply(body) ?? this.invalid());
  }

  pos(): Promise<PointerReply> {
    return this.request({ cmd: "pos" }).then((body) => parsePointerReply(body) ?? this.invalid());
  }

  /** An admin window or blocked input comes back as `{ ok: false }`; anything else that fails rejects. */
  act(action: HelperAction): Promise<ActReply> {
    return this.request({ cmd: "act", action }).then(
      (): ActReply => ({ ok: true }),
      (err: unknown): ActReply => {
        if (err instanceof HelperError && (err.reason === "elevated" || err.reason === "blocked")) return { ok: false, reason: err.reason };
        throw err;
      },
    );
  }

  /** Ends the session: pending requests reject as "stopped", the process is killed, and no exit is reported. */
  stop(): void {
    this.stopped = true;
    this.shutdown(new HelperError("stopped"));
  }

  private invalid(): never {
    throw new HelperError("invalid");
  }

  private request(req: HelperRequest): Promise<Record<string, unknown>> {
    const proc = this.proc;
    if (!proc || this.starting) return Promise.reject(new HelperError(this.stopped ? "stopped" : "exited", "not running"));
    const id = this.nextId++;
    let line: string;
    try {
      line = requestLine(id, req);
    } catch (err) {
      return Promise.reject(err);
    }
    return new Promise((resolve, reject) => {
      const cancelTimer = this.timers.after(this.timeoutMs, () => {
        if (this.pending.delete(id)) reject(new HelperError("timeout"));
      });
      this.pending.set(id, { resolve, reject, cancelTimer });
      proc.write(line);
    });
  }

  private onLine(proc: HelperProcess, line: string): void {
    if (proc !== this.proc) return;
    const parsed = parseHelperLine(line);
    if (!parsed) {
      // Never the text itself: it could carry something read from another app.
      this.log.warn("gaze_helper_line_invalid", { chars: line.length });
      return;
    }
    if (parsed.kind === "ready") {
      const starting = this.starting;
      this.starting = null;
      starting?.cancelTimer();
      starting?.resolve();
      return;
    }
    const pending = this.pending.get(parsed.id);
    // A late reply to a request that already timed out.
    if (!pending) return;
    this.pending.delete(parsed.id);
    pending.cancelTimer();
    if (parsed.ok) pending.resolve(parsed.body);
    else pending.reject(new HelperError(parsed.reason, parsed.error ?? undefined));
  }

  private onExit(proc: HelperProcess, code: number | null): void {
    if (proc !== this.proc) return;
    const wasStarting = this.starting !== null;
    this.shutdown(new HelperError("exited", `code ${code}`));
    if (this.stopped) return;
    this.log.warn("gaze_helper_exit", { code });
    // A helper that dies while starting is reported by start()'s rejection instead.
    if (!wasStarting) this.events.onExit(code);
  }

  private failStart(err: HelperError): void {
    if (!this.starting) return;
    this.shutdown(err);
  }

  /** Forgets the process (its later exit is ignored), rejects whatever waits on it, and kills it. */
  private shutdown(err: HelperError): void {
    const proc = this.proc;
    this.proc = null;
    const starting = this.starting;
    this.starting = null;
    starting?.cancelTimer();
    starting?.reject(err);
    for (const pending of this.pending.values()) {
      pending.cancelTimer();
      pending.reject(err);
    }
    this.pending.clear();
    proc?.kill();
  }
}
