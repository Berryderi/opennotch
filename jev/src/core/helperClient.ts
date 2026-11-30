// The machinery of the PowerShell helper client (the voice control helper; the gaze pointer helper is gone): one request
// per line on the helper's stdin, one JSON reply per line on its stdout, matched by id, with a timeout per request
// and a start timeout for the C# compile. Replies are untrusted input; nothing a helper returns is logged beyond
// lengths and counts, because it can carry text read from other apps.
import type { Logger } from "./log";

/** Far beyond any real virtual desktop: a coordinate past this makes a reply malformed. */
export const MAX_COORD = 1_000_000;
/** UI Automation control type names are short words ("Button", "ListItem"). */
export const CONTROL_TYPE = /^[A-Za-z]{1,32}$/;
/** The only error text a helper sends: a .NET exception's type name. */
export const ERROR_NAME = /^[A-Za-z0-9_.`]{1,128}$/;

/** Every fixed failure word either helper uses; each helper accepts only its own subset. */
export type HelperFailure = "elevated" | "blocked" | "error" | "bad" | "changed" | "password" | "gone";

export type HelperLine =
  | { kind: "ready" }
  | { kind: "reply"; id: number; ok: true; body: Record<string, unknown> }
  | { kind: "reply"; id: number; ok: false; reason: HelperFailure; error: string | null };

/** The helper process as the client sees it: a PowerShell child in the app (src/core/screen/helperProcess.ts), a fake in tests. */
export interface HelperProcess {
  write(line: string): void;
  onLine(callback: (line: string) => void): void;
  /** It ended, or never started (null code). May be called more than once. */
  onExit(callback: (code: number | null) => void): void;
  kill(): void;
}

export interface HelperEvents {
  /** The helper ended without `stop()` after it had started: it can't be used any more. */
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
    label = "pointer helper",
  ) {
    super(detail ? `${label} ${reason}: ${detail}` : `${label} ${reason}`);
  }
}

export const isRecord = (raw: unknown): Record<string, unknown> | null =>
  typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
export const isCoord = (v: unknown): v is number => Number.isInteger(v) && Math.abs(v as number) <= MAX_COORD;
export const isSize = (v: unknown): v is number => isCoord(v) && v > 0;

/** One reply line; `failures` is the set of failure words this helper may send. */
export function parseHelperLineWith(line: string, failures: readonly string[]): HelperLine | null {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }
  const r = isRecord(raw);
  if (!r) return null;
  if (r.ready === true) return { kind: "ready" };
  if (!Number.isSafeInteger(r.id) || (r.id as number) <= 0 || typeof r.ok !== "boolean") return null;
  const id = r.id as number;
  if (r.ok) return { kind: "reply", id, ok: true, body: r };
  if (typeof r.reason !== "string" || !failures.includes(r.reason)) return null;
  const error = typeof r.error === "string" && ERROR_NAME.test(r.error) ? r.error : null;
  return { kind: "reply", id, ok: false, reason: r.reason as HelperFailure, error };
}

export interface HelperClientOptions {
  spawn: () => HelperProcess;
  log: Logger;
  events: HelperEvents;
  timers: HelperTimers;
  timeoutMs: number;
  startTimeoutMs: number;
  /** The failure words this helper may send. */
  failures: readonly string[];
  /** Log events are `${logPrefix}_line_invalid` and `${logPrefix}_exit`. */
  logPrefix: string;
  /** Start of every HelperError message. */
  label: string;
}

interface Pending {
  resolve(body: Record<string, unknown>): void;
  reject(err: Error): void;
  cancelTimer(): void;
}

/** One helper process for one session: `start`, requests, then `stop`. Not restarted: the caller decides. */
export class HelperClient {
  private proc: HelperProcess | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private starting: { resolve(): void; reject(err: Error): void; cancelTimer(): void } | null = null;
  private stopped = false;

  constructor(private readonly opts: HelperClientOptions) {}

  /** Resolves once the helper says it is ready (it compiles its C# first). */
  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      let proc: HelperProcess;
      try {
        proc = this.opts.spawn();
      } catch (err) {
        reject(this.error("exited", String(err)));
        return;
      }
      this.proc = proc;
      const cancelTimer = this.opts.timers.after(this.opts.startTimeoutMs, () => this.failStart(this.error("timeout")));
      this.starting = { resolve, reject, cancelTimer };
      proc.onLine((line) => this.onLine(proc, line));
      proc.onExit((code) => this.onExit(proc, code));
    });
  }

  /**
   * Sends the line `build(id)` returns and resolves with the reply's body. `build` may throw (a RangeError for a
   * value that is not a valid argument): nothing is written then. `timeoutMs` overrides the default for slow lookups.
   */
  request(build: (id: number) => string, timeoutMs?: number): Promise<Record<string, unknown>> {
    const proc = this.proc;
    if (!proc || this.starting) return Promise.reject(this.error(this.stopped ? "stopped" : "exited", "not running"));
    const id = this.nextId++;
    let line: string;
    try {
      line = build(id);
    } catch (err) {
      return Promise.reject(err);
    }
    return new Promise((resolve, reject) => {
      const cancelTimer = this.opts.timers.after(timeoutMs ?? this.opts.timeoutMs, () => {
        if (this.pending.delete(id)) reject(this.error("timeout"));
      });
      this.pending.set(id, { resolve, reject, cancelTimer });
      proc.write(line);
    });
  }

  /** Ends the session: pending requests reject as "stopped", the process is killed, and no exit is reported. */
  stop(): void {
    this.stopped = true;
    this.shutdown(this.error("stopped"));
  }

  /** The error a reply that fails validation turns into. */
  invalid(): never {
    throw this.error("invalid");
  }

  private error(reason: HelperError["reason"], detail?: string): HelperError {
    return new HelperError(reason, detail, this.opts.label);
  }

  private onLine(proc: HelperProcess, line: string): void {
    if (proc !== this.proc) return;
    const parsed = parseHelperLineWith(line, this.opts.failures);
    if (!parsed) {
      // Never the text itself: it could carry something read from another app.
      this.opts.log.warn(`${this.opts.logPrefix}_line_invalid`, { chars: line.length });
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
    else pending.reject(this.error(parsed.reason, parsed.error ?? undefined));
  }

  private onExit(proc: HelperProcess, code: number | null): void {
    if (proc !== this.proc) return;
    const wasStarting = this.starting !== null;
    this.shutdown(this.error("exited", `code ${code}`));
    if (this.stopped) return;
    this.opts.log.warn(`${this.opts.logPrefix}_exit`, { code });
    // A helper that dies while starting is reported by start()'s rejection instead.
    if (!wasStarting) this.opts.events.onExit(code);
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
