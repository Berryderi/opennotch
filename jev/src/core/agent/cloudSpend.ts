// Today's cloud spend, in dollars, for the daily limit (voiceAgentCloudDailyUsd). Kept in the app's data folder so a
// restart does not reset it; a new local day starts again at zero. Holds a date and a number, nothing else.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Logger } from "../log";

interface Saved {
  day: string;
  usd: number;
}

/** The local date, YYYY-MM-DD: the limit follows the owner's own day. */
function localDay(ms: number): string {
  const d = new Date(ms);
  const two = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

export class CloudSpend {
  private constructor(
    private readonly file: string,
    private saved: Saved,
    private readonly log: Logger,
    private readonly now: () => number,
  ) {}

  static load(file: string, log: Logger, now: () => number): CloudSpend {
    const today = localDay(now());
    if (!existsSync(file)) return new CloudSpend(file, { day: today, usd: 0 }, log, now);
    try {
      const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<Saved> | null;
      if (typeof raw?.day !== "string" || typeof raw.usd !== "number" || !Number.isFinite(raw.usd) || raw.usd < 0) throw new Error("bad shape");
      return new CloudSpend(file, { day: raw.day, usd: raw.usd }, log, now);
    } catch {
      // Unknown spend: today counts as used up, so a damaged file can't let the cloud run past the limit.
      log.warn("cloud_spend_invalid", {});
      return new CloudSpend(file, { day: today, usd: Number.POSITIVE_INFINITY }, log, now);
    }
  }

  day(): string {
    return localDay(this.now());
  }

  /** Dollars spent today. */
  today(): number {
    return this.saved.day === this.day() ? this.saved.usd : 0;
  }

  add(usd: number): void {
    if (!Number.isFinite(usd) || usd <= 0) return;
    const day = this.day();
    this.saved = { day, usd: (this.saved.day === day ? this.saved.usd : 0) + usd };
    if (!Number.isFinite(this.saved.usd)) return; // a damaged file's "used up" stays in memory only
    try {
      mkdirSync(path.dirname(this.file), { recursive: true });
      const temp = `${this.file}.tmp`;
      writeFileSync(temp, JSON.stringify(this.saved));
      renameSync(temp, this.file);
    } catch (err) {
      this.log.error("cloud_spend_save_failed", { error: String(err) });
    }
  }
}
