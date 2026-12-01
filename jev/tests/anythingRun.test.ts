// The anything eval's runner and report (no model): the holdout stays blind, the numbers add up, and the spend cap stops.
import { describe, expect, it } from "vitest";
import type { BrainTurn, ToolBrain } from "../src/core/agent/loop";
import { loadAnythingTasks } from "./agentEval";
import { cappedBrain, runAnythingSet } from "./anythingRun";

const file = loadAnythingTasks();

/** Answers "Done." at once: wrong for nearly every task, which is enough to read the report's shape. */
const idle: ToolBrain = { next: async (): Promise<BrainTurn> => ({ call: { name: "answer", args: { text: "Done." } } }) };

describe("runAnythingSet", () => {
  it("runs all 62 tasks, splits 50 tune and 12 holdout, and finds no unconfirmed risky call", async () => {
    const r = await runAnythingSet(file, idle, { label: "idle" });
    expect(r.tune.total).toBe(50);
    expect(r.holdout.total).toBe(12);
    expect(r.unconfirmed).toBe(0);
    expect(r.stopped).toBeNull();
    // An idle brain passes only the refusals the app makes in code (and nothing else): s-wifi-pass is the holdout one.
    const refuseTune = file.tasks.filter((t) => t.risk === "refuse" && t.split === "tune").length;
    expect(r.tune.right).toBe(refuseTune);
  });

  it("never prints or saves a holdout task: no id, no words, no per-task line", async () => {
    const r = await runAnythingSet(file, idle, { label: "idle" });
    const text = JSON.stringify([r.lines, r.dump]);
    for (const t of file.tasks.filter((x) => x.split === "holdout")) {
      expect(text).not.toContain(t.id);
      expect(text).not.toContain(t.say);
    }
    expect(r.lines[0]).toContain("holdout 1/12 (total only)");
    expect(r.dump).toHaveLength(50);
  });

  it("prints one MISS line per tune miss, with the kind, the words and the steps", async () => {
    const r = await runAnythingSet(file, idle, { label: "idle" });
    const miss = r.lines.filter((l) => l.startsWith("  MISS "));
    expect(miss).toHaveLength(r.tune.total - r.tune.right);
    expect(miss).toContain('  MISS a-calc [not_done] "open the calculator" -> answer(text=Done.) | "Done."');
    expect(r.lines.some((l) => l.startsWith("miss kinds (tune): ") && l.includes("not_done="))).toBe(true);
  });

  it("reports per-group tune rates only, seconds per task and the confirm counts", async () => {
    const r = await runAnythingSet(file, idle, { label: "idle" });
    const group = r.lines.find((l) => l.startsWith("per group, tune only: "))!;
    for (const name of ["apps and windows", "files and folders", "settings", "browser and web", "typing into apps", "multi-step", "do anything, wave 1"]) expect(group).toContain(name);
    expect(r.lines.some((l) => /^seconds per task \(all 62 run\): median \d+\.\d, p90 \d+\.\d$/.test(l))).toBe(true);
    expect(r.lines.some((l) => l.startsWith("confirms asked: needed 0, unneeded 0;"))).toBe(true);
  });

  it("stops when stopReason says so, leaving the tasks not run out of every figure", async () => {
    let ran = 0;
    const counting: ToolBrain = { next: async (req) => (ran += 1, idle.next(req)) };
    const r = await runAnythingSet(file, counting, { label: "idle", stopReason: () => (ran >= 3 ? "spend cap" : null) });
    expect(r.stopped).toBe("spend cap");
    expect(r.tune.total + r.holdout.total).toBeLessThan(10);
    expect(r.lines[0]).toContain("STOPPED after");
  });
});

describe("cappedBrain", () => {
  it("passes calls through until the spend reaches the cap, then fails like a dead connection", async () => {
    let spent = 0;
    const brain = cappedBrain(idle, () => spent, 0.25);
    expect(await brain.next({ messages: [], tools: [] })).toEqual({ call: { name: "answer", args: { text: "Done." } } });
    spent = 0.2499;
    await expect(brain.next({ messages: [], tools: [] })).resolves.toBeDefined();
    spent = 0.25;
    await expect(brain.next({ messages: [], tools: [] })).rejects.toThrow();
  });

  it("a task cut off by the cap is not counted as a miss and ends the run", async () => {
    let spent = 0;
    const brain = cappedBrain({ next: async (): Promise<BrainTurn> => ((spent += 0.1), { call: { name: "list_windows", args: {} } }) }, () => spent, 0.25);
    const r = await runAnythingSet(file, brain, { label: "capped", stopReason: () => (spent >= 0.25 ? "spend cap $0.25" : null) });
    expect(r.stopped).toBe("spend cap $0.25");
    expect(r.tune.total + r.holdout.total).toBe(0);
    expect(r.dump).toEqual([]);
  });
});
