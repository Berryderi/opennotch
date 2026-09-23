import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";

export type Level = "info" | "warn" | "error";

export interface Logger {
  info(event: string, data?: Record<string, unknown>): void;
  warn(event: string, data?: Record<string, unknown>): void;
  error(event: string, data?: Record<string, unknown>): void;
}

/** JSON lines, one file per UTC day. */
export function createLogger(dir: string, now: () => Date = () => new Date()): Logger {
  mkdirSync(dir, { recursive: true });
  const write = (level: Level, event: string, data: Record<string, unknown> = {}): void => {
    const ts = now().toISOString();
    const file = path.join(dir, `${ts.slice(0, 10)}.jsonl`);
    try {
      appendFileSync(file, JSON.stringify({ ts, level, event, ...data }) + "\n");
    } catch (err) {
      // Logging must never take the launcher down; stderr is the last resort.
      process.stderr.write(`log write failed: ${String(err)}\n`);
    }
  };
  return {
    info: (event, data) => write("info", event, data),
    warn: (event, data) => write("warn", event, data),
    error: (event, data) => write("error", event, data),
  };
}

export const nullLogger: Logger = { info() {}, warn() {}, error() {} };
