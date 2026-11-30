import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BRAIN_NOTES, CLOUD_DOWN_MS, SwitchingBrain, type CloudChoice } from "../src/core/agent/brainSwitch";
import { CloudBrainError } from "../src/core/agent/claudeToolBrain";
import { CloudSpend } from "../src/core/agent/cloudSpend";
import type { AgentMessage, BrainTurn, ToolBrain } from "../src/core/agent/loop";
import { TOOLS } from "../src/core/agent/tools";
import type { Logger } from "../src/core/log";

const tmp = () => mkdtempSync(path.join(os.tmpdir(), "jl-spend-"));
const recording = () => {
  const events: string[] = [];
  const log: Logger = { info: (e) => events.push(e), warn: (e) => events.push(e), error: (e) => events.push(e) };
  return { log, events };
};

describe("CloudSpend", () => {
  const at = (iso: string) => () => new Date(iso).getTime();

  it("adds up today's dollars and keeps them across restarts", () => {
    const file = path.join(tmp(), "cloud-spend.json");
    const now = at("2026-11-25T21:00:00");
    const spend = CloudSpend.load(file, recording().log, now);
    expect(spend.today()).toBe(0);
    spend.add(0.25);
    spend.add(0.5);
    expect(spend.today()).toBeCloseTo(0.75, 10);
    expect(CloudSpend.load(file, recording().log, now).today()).toBeCloseTo(0.75, 10);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ day: "2026-11-25", usd: 0.75 });
  });

  it("starts again at zero on a new local day", () => {
    const file = path.join(tmp(), "cloud-spend.json");
    let t = new Date("2026-11-25T23:59:00").getTime();
    const spend = CloudSpend.load(file, recording().log, () => t);
    spend.add(2);
    t = new Date("2026-11-26T00:01:00").getTime();
    expect(spend.today()).toBe(0);
    expect(spend.day()).toBe("2026-11-26");
  });

  it("ignores a cost that is not a positive number", () => {
    const spend = CloudSpend.load(path.join(tmp(), "s.json"), recording().log, at("2026-11-25T10:00:00"));
    for (const usd of [Number.NaN, -1, Number.POSITIVE_INFINITY, 0]) spend.add(usd);
    expect(spend.today()).toBe(0);
  });

  it("counts a damaged file as today's limit used up (money: the safe side), and says so", () => {
    const file = path.join(tmp(), "cloud-spend.json");
    writeFileSync(file, "{not json");
    const { log, events } = recording();
    const spend = CloudSpend.load(file, log, at("2026-11-25T10:00:00"));
    expect(spend.today()).toBe(Number.POSITIVE_INFINITY);
    expect(events).toEqual(["cloud_spend_invalid"]);
    writeFileSync(file, JSON.stringify({ day: "2026-11-25", usd: "lots" }));
    expect(CloudSpend.load(file, recording().log, at("2026-11-25T10:00:00")).today()).toBe(Number.POSITIVE_INFINITY);
  });

  it("does not write a file until something was spent", () => {
    const file = path.join(tmp(), "cloud-spend.json");
    CloudSpend.load(file, recording().log, at("2026-11-25T10:00:00")).today();
    expect(existsSync(file)).toBe(false);
  });
});

const SYSTEM: AgentMessage = { role: "system", content: "rules" };
const USER: AgentMessage = { role: "user", content: "Request: hi" };
const call = { name: "list_windows", args: {} };

function fakeBrain(name: string, turns: (BrainTurn | Error)[], seen: string[]): ToolBrain {
  return {
    next: async () => {
      seen.push(name);
      const t = turns.shift();
      if (!t) throw new Error("no turn");
      if (t instanceof Error) throw t;
      return t;
    },
  };
}

function rig(opts: { choice?: () => CloudChoice; spent?: () => number; cap?: number; cloudTurns?: (BrainTurn | Error)[]; localTurns?: (BrainTurn | Error)[] } = {}) {
  const seen: string[] = [];
  const cloud = fakeBrain("cloud", opts.cloudTurns ?? [{ text: "c1" }, { text: "c2" }, { text: "c3" }], seen);
  const local = fakeBrain("local", opts.localTurns ?? [{ text: "l1" }, { text: "l2" }, { text: "l3" }], seen);
  const { log, events } = recording();
  let day = "2026-11-25";
  let now = 1_000_000;
  const brain = new SwitchingBrain({
    local,
    cloud: opts.choice ?? (() => ({ brain: cloud })),
    spend: { today: opts.spent ?? (() => 0), day: () => day },
    dailyUsd: () => opts.cap ?? 1,
    now: () => now,
    log,
  });
  return { brain, seen, events, setDay: (d: string) => (day = d), advance: (ms: number) => (now += ms) };
}
const ask = (brain: ToolBrain, messages: AgentMessage[] = [SYSTEM, USER]) => brain.next({ messages, tools: TOOLS });

describe("SwitchingBrain", () => {
  it("uses the cloud brain when it is chosen, a key is saved and today's limit is not reached; no note", async () => {
    const { brain, seen } = rig();
    expect(await ask(brain)).toEqual({ text: "c1" });
    expect(seen).toEqual(["cloud"]);
    expect(brain.takeNote()).toBeNull();
  });

  it("uses the local model when the setting is local, with no note", async () => {
    const { brain, seen } = rig({ choice: () => ({ off: "setting" }) });
    await ask(brain);
    expect(seen).toEqual(["local"]);
    expect(brain.takeNote()).toBeNull();
  });

  it("claude with no key saved: the local model, one log line and a note once", async () => {
    const { brain, seen, events } = rig({ choice: () => ({ off: "no_key" }) });
    await ask(brain);
    expect(brain.takeNote()).toBe(BRAIN_NOTES.no_key);
    await ask(brain);
    expect(brain.takeNote()).toBeNull();
    expect(seen).toEqual(["local", "local"]);
    expect(events.filter((e) => e === "cloud_brain_no_key")).toHaveLength(1);
  });

  it("past today's limit: the local model with a note once a day, and a new day tries the cloud again", async () => {
    let spent = 1;
    const { brain, seen, setDay } = rig({ spent: () => spent });
    await ask(brain);
    expect(brain.takeNote()).toBe(BRAIN_NOTES.limit);
    expect(BRAIN_NOTES.limit).toBe("Today's cloud limit is used up; using the local model");
    await ask(brain);
    expect(brain.takeNote()).toBeNull();
    setDay("2026-11-26");
    spent = 0;
    await ask(brain);
    expect(seen).toEqual(["local", "local", "cloud"]);
  });

  it("a limit of zero never uses the cloud", async () => {
    const { brain, seen } = rig({ cap: 0 });
    await ask(brain);
    expect(seen).toEqual(["local"]);
  });

  it("keeps a request on the brain it began on, but leaves the cloud mid-request once the limit is passed", async () => {
    let spent = 0;
    const { brain, seen } = rig({ spent: () => spent, cloudTurns: [{ call }, { call }], localTurns: [{ text: "l" }] });
    const more = (n: number): AgentMessage[] => [SYSTEM, USER, ...Array.from({ length: n }, (): AgentMessage[] => [{ role: "assistant", call }, { role: "tool", name: "list_windows", content: "x" }]).flat()];
    await ask(brain);
    await ask(brain, more(1));
    spent = 5;
    expect(await ask(brain, more(2))).toEqual({ text: "l" });
    expect(seen).toEqual(["cloud", "cloud", "local"]);
    expect(brain.takeNote()).toBe(BRAIN_NOTES.limit);
  });

  it("a request begun on the local model stays local, even if the cloud becomes available", async () => {
    let choice: CloudChoice = { off: "setting" };
    const { brain, seen } = rig({ choice: () => choice, localTurns: [{ call }, { text: "l" }] });
    await ask(brain);
    choice = { brain: fakeBrain("cloud", [{ text: "c" }], seen) };
    await ask(brain, [SYSTEM, USER, { role: "assistant", call }, { role: "tool", name: "list_windows", content: "x" }]);
    expect(seen).toEqual(["local", "local"]);
  });

  it("a cloud failure is passed on, never retried and never sent to the local model; the note says why", async () => {
    const { brain, seen } = rig({ cloudTurns: [new CloudBrainError("auth")] });
    await expect(ask(brain)).rejects.toBeInstanceOf(CloudBrainError);
    expect(seen).toEqual(["cloud"]);
    expect(brain.takeNote()).toBe(BRAIN_NOTES.auth);
    expect(brain.takeNote()).toBeNull();
  });

  it("has a plain note for every cloud failure", () => {
    for (const failure of ["auth", "rate_limit", "busy", "http", "connection", "timeout", "bad_reply"] as const) {
      expect(BRAIN_NOTES[failure]).toMatch(/^[A-Z].*[^.]$/);
    }
  });

  it("a note left from a request is dropped when the next one starts", async () => {
    const { brain } = rig({ choice: () => ({ off: "no_key" }) });
    await ask(brain);
    await ask(brain);
    expect(brain.takeNote()).toBeNull();
  });

  it("cloudFirst: true only when the cloud brain would answer a new request now", () => {
    expect(rig().brain.cloudFirst()).toBe(true);
    expect(rig({ choice: () => ({ off: "setting" }) }).brain.cloudFirst()).toBe(false);
    expect(rig({ choice: () => ({ off: "no_key" }) }).brain.cloudFirst()).toBe(false);
    expect(rig({ spent: () => 1 }).brain.cloudFirst()).toBe(false);
    expect(rig({ cap: 0 }).brain.cloudFirst()).toBe(false);
  });

  for (const failure of ["connection", "timeout"] as const) {
    it(`a ${failure} failure marks Claude unreachable for a while: new requests go local with a note once, then the cloud again`, async () => {
      const { brain, seen, events, advance } = rig({ cloudTurns: [new CloudBrainError(failure), { text: "c" }] });
      await expect(ask(brain)).rejects.toBeInstanceOf(CloudBrainError);
      expect(brain.takeNote()).toBe(BRAIN_NOTES[failure]);
      expect(brain.cloudFirst()).toBe(false);
      expect(events).toContain("cloud_brain_down");
      await ask(brain);
      expect(brain.takeNote()).toBe(BRAIN_NOTES.down);
      await ask(brain);
      expect(brain.takeNote()).toBeNull();
      advance(CLOUD_DOWN_MS);
      expect(brain.cloudFirst()).toBe(true);
      expect(await ask(brain)).toEqual({ text: "c" });
      expect(seen).toEqual(["cloud", "local", "local", "cloud"]);
    });
  }

  it("other cloud failures (a refused key, a busy service) do not mark Claude unreachable", async () => {
    const { brain } = rig({ cloudTurns: [new CloudBrainError("auth"), new CloudBrainError("busy")] });
    await expect(ask(brain)).rejects.toBeInstanceOf(CloudBrainError);
    await expect(ask(brain)).rejects.toBeInstanceOf(CloudBrainError);
    expect(brain.cloudFirst()).toBe(true);
  });
});
