import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Budget, BudgetedJudge, BudgetExceededError, PRICE_PER_INPUT_TOKEN_USD } from "../src/core/budget";
import type { Judge, JudgeResult } from "../src/core/jev";
import { nullLogger, type Logger } from "../src/core/log";

const CAPS = { dailyUsd: 0.1, monthlyUsd: 2 };
/** Fewest whole tokens that cost at least `usd`. */
const tokensFor = (usd: number) => Math.ceil(usd / PRICE_PER_INPUT_TOKEN_USD);
const tmpFile = () => path.join(mkdtempSync(path.join(os.tmpdir(), "jl-usage-")), "usage.json");

function clock(start: string) {
  let t = new Date(start);
  return { now: () => t, set: (s: string) => { t = new Date(s); } };
}

describe("Budget", () => {
  it("allows Jev until the daily cap is spent, then blocks for the rest of the day", () => {
    const c = clock("2026-09-23T10:00:00");
    const budget = Budget.load(tmpFile(), CAPS, nullLogger, c.now);
    expect(budget.blocked()).toBeNull();
    budget.record(tokensFor(0.06));
    expect(budget.blocked()).toBeNull();
    budget.record(tokensFor(0.05));
    expect(budget.blocked()).toBe("day");
    c.set("2026-09-24T00:01:00");
    expect(budget.blocked()).toBeNull();
  });

  it("blocks for the rest of the month once the monthly cap is spent", () => {
    const c = clock("2026-09-01T10:00:00");
    const budget = Budget.load(tmpFile(), { dailyUsd: 5, monthlyUsd: 2 }, nullLogger, c.now);
    budget.record(tokensFor(2.01));
    c.set("2026-09-15T10:00:00");
    expect(budget.blocked()).toBe("month");
    c.set("2026-10-01T00:01:00");
    expect(budget.blocked()).toBeNull();
  });

  it("keeps the running totals across restarts", () => {
    const file = tmpFile();
    const c = clock("2026-09-23T10:00:00");
    Budget.load(file, CAPS, nullLogger, c.now).record(tokensFor(0.04));
    const reloaded = Budget.load(file, CAPS, nullLogger, c.now);
    expect(reloaded.summary().dayUsd).toBeCloseTo(0.04, 6);
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ day: "2026-09-23", month: "2026-09" });
  });

  it("starts from zero and logs when the usage file is corrupt", () => {
    const file = tmpFile();
    writeFileSync(file, "{ nope");
    const events: string[] = [];
    const log: Logger = { ...nullLogger, error: (e) => events.push(e) };
    expect(Budget.load(file, CAPS, log).summary().dayUsd).toBe(0);
    expect(events).toEqual(["usage_invalid"]);
  });
});

describe("BudgetedJudge", () => {
  const result: JudgeResult = { items: [], model: "jev-1.13.0", inputTokens: tokensFor(0.06), latencyMs: 5 };

  it("records what each Jev call cost", async () => {
    const budget = Budget.load(tmpFile(), CAPS, nullLogger, () => new Date("2026-09-23T10:00:00"));
    const inner: Judge = { judge: async () => result };
    await new BudgetedJudge(inner, budget).judge("x", [{ item: "x", choices: [{ label: "A", description: null }] }], []);
    expect(budget.summary().dayUsd).toBeCloseTo(0.06, 6);
  });

  it("refuses without calling Jev once the cap is reached", async () => {
    const budget = Budget.load(tmpFile(), CAPS, nullLogger, () => new Date("2026-09-23T10:00:00"));
    budget.record(tokensFor(0.1));
    let called = false;
    const inner: Judge = { judge: async () => { called = true; return result; } };
    await expect(new BudgetedJudge(inner, budget).judge("x", [{ item: "x", choices: [{ label: "A", description: null }] }], [])).rejects.toBeInstanceOf(BudgetExceededError);
    expect(called).toBe(false);
  });
});
