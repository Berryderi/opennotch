import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Judge, JudgeResult } from "./jev";
import type { Logger } from "./log";

/** US$ per input token for jev-1.13.0 (docs.typesafe.ai/models, retrieved 2026-09-23). Output is free. */
export const PRICE_PER_INPUT_TOKEN_USD = 0.042 / 1_000_000;

export interface Caps {
  dailyUsd: number;
  monthlyUsd: number;
}

export type BudgetBlock = "day" | "month" | null;

interface Usage {
  day: string;
  dayUsd: number;
  month: string;
  monthUsd: number;
}

/** Local calendar date: the user's "today" ends at their midnight, not UTC's. */
function localDay(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * Local spend tracker for Jev, priced from the token counts Jev reports.
 * The cap is checked before each call, so it can be overshot by at most the calls already in flight.
 */
export class Budget {
  private constructor(
    private readonly file: string,
    private usage: Usage,
    private readonly caps: Caps,
    private readonly log: Logger,
    private readonly now: () => Date,
  ) {}

  static load(file: string, caps: Caps, log: Logger, now: () => Date = () => new Date()): Budget {
    let usage: Usage = { day: "", dayUsd: 0, month: "", monthUsd: 0 };
    if (existsSync(file)) {
      try {
        usage = JSON.parse(readFileSync(file, "utf8").replace(/^﻿/, "")) as Usage;
      } catch (err) {
        log.error("usage_invalid", { file, error: String(err) });
      }
    }
    return new Budget(file, usage, caps, log, now);
  }

  blocked(): BudgetBlock {
    const u = this.current();
    if (u.monthUsd >= this.caps.monthlyUsd) return "month";
    if (u.dayUsd >= this.caps.dailyUsd) return "day";
    return null;
  }

  record(inputTokens: number): void {
    const u = this.current();
    const cost = inputTokens * PRICE_PER_INPUT_TOKEN_USD;
    this.usage = { ...u, dayUsd: u.dayUsd + cost, monthUsd: u.monthUsd + cost };
    try {
      mkdirSync(path.dirname(this.file), { recursive: true });
      writeFileSync(this.file, JSON.stringify(this.usage, null, 2));
    } catch (err) {
      this.log.error("usage_save_failed", { file: this.file, error: String(err) });
    }
  }

  summary(): { dayUsd: number; monthUsd: number; caps: Caps } {
    const u = this.current();
    return { dayUsd: u.dayUsd, monthUsd: u.monthUsd, caps: this.caps };
  }

  /** Totals rolled over to today and this month. */
  private current(): Usage {
    const day = localDay(this.now());
    const month = day.slice(0, 7);
    return {
      day,
      month,
      dayUsd: this.usage.day === day ? this.usage.dayUsd : 0,
      monthUsd: this.usage.month === month ? this.usage.monthUsd : 0,
    };
  }
}

export class BudgetExceededError extends Error {
  override name = "BudgetExceededError";

  constructor(readonly block: "day" | "month") {
    super(`Jev ${block === "day" ? "daily" : "monthly"} budget reached`);
  }
}

/** Wraps a Judge so it refuses once the budget is spent and records what each call cost. */
export class BudgetedJudge implements Judge {
  constructor(
    private readonly inner: Judge,
    private readonly budget: Budget,
  ) {}

  async judge(input: string, items: string[], labels: string[], profileLabels: string[]): Promise<JudgeResult> {
    const block = this.budget.blocked();
    if (block) throw new BudgetExceededError(block);
    const result = await this.inner.judge(input, items, labels, profileLabels);
    this.budget.record(result.inputTokens);
    return result;
  }
}
