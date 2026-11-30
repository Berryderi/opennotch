// Gaze cursor mode's pointer helper (resources/gaze-cursor.ps1) as main sees it: one request per line on the
// helper's stdin, one JSON reply per line on its stdout, matched by id. Replies are validated like any other
// untrusted input, and nothing the helper returns is logged beyond counts: it reads other apps' UI.
import path from "node:path";
import {
  HelperClient,
  HelperError,
  isCoord as coord,
  isRecord as record,
  isSize as size,
  parseHelperLineWith,
  CONTROL_TYPE,
  type HelperEvents,
  type HelperLine,
  type HelperProcess,
  type HelperTimers,
} from "../helperClient";
import type { Logger } from "../log";
import type { PointerReply } from "./hand";
import type { Point } from "./pointer";
import type { Clickable } from "./snap";

// The shared client machinery lives in src/core/helperClient.ts; these stay importable from here.
export { HelperError };
export type { HelperEvents, HelperLine, HelperProcess, HelperTimers };

/** A reply with more items than this is refused (the helper stops at the same number). */
export const MAX_ITEMS = 64;
/** More wheel notches than this in one command is a bug, not a scroll. */
export const MAX_NOTCHES = 100;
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

export function parseHelperLine(line: string): HelperLine | null {
  return parseHelperLineWith(line, FAILURES);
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

/** One helper process for one gaze session: `start`, requests, then `stop`. Not restarted: gaze mode decides. */
export class CursorHelper {
  private readonly client: HelperClient;

  constructor(spawn: () => HelperProcess, log: Logger, events: HelperEvents, timers: HelperTimers, timeoutMs: number, startTimeoutMs: number) {
    this.client = new HelperClient({ spawn, log, events, timers, timeoutMs, startTimeoutMs, failures: FAILURES, logPrefix: "gaze_helper", label: "pointer helper" });
  }

  /** Resolves once the helper says it is ready (it compiles its C# first). */
  start(): Promise<void> {
    return this.client.start();
  }

  near(at: Point, r: number): Promise<NearReply> {
    return this.request({ cmd: "near", at, r }).then((body) => parseNearReply(body) ?? this.client.invalid());
  }

  /** Puts the pointer at `to` only if it is still at `expect` (null: regardless). */
  move(to: Point, expect: Point | null): Promise<PointerReply> {
    return this.request({ cmd: "move", to, expect }).then((body) => parsePointerReply(body) ?? this.client.invalid());
  }

  pos(): Promise<PointerReply> {
    return this.request({ cmd: "pos" }).then((body) => parsePointerReply(body) ?? this.client.invalid());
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
    this.client.stop();
  }

  private request(req: HelperRequest): Promise<Record<string, unknown>> {
    return this.client.request((id) => requestLine(id, req));
  }
}
