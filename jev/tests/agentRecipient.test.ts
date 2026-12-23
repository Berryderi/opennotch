import { describe, expect, it } from "vitest";
import { type AgentPorts, type BrainTurn, runAgent, type ToolCall } from "../src/core/agent/loop";
import { sendNeedsConfirm } from "../src/core/agent/sends";
import type { Logger } from "../src/core/log";

// Video run 2026-12-22: "Email Sam that I'm running late" showed a card "to Sam", failed after the yes, then showed a
// second card with an address the model made up at example.com.

const quiet: Logger = { info: () => {}, warn: () => {}, error: () => {} };
const SAY = "Email Sam that I'm running late.";
const draft = (to?: string): BrainTurn => ({ call: { name: "compose_email", args: { ...(to !== undefined ? { to } : {}), body: "I'm running late." } } });
const ANSWER: BrainTurn = { call: { name: "answer", args: { text: "Draft open." } } };

/** The loop with the app's own send rule deciding what asks, so "no card" means the owner really saw none. */
async function play(say: string, turns: BrainTurn[]) {
  const ran: Record<string, unknown>[] = [];
  const cards: ToolCall[] = [];
  let i = 0;
  let t = 0;
  const ports: AgentPorts = {
    brain: { next: async () => turns[Math.min(i++, turns.length - 1)]! },
    run: async (_name, args) => (ran.push(args as Record<string, unknown>), { ok: true, text: "opened a draft" }),
    confirm: async (c) => (cards.push(c), true),
    callNeedsConfirm: (c, earlier) => sendNeedsConfirm(c, null, say, earlier),
    log: quiet,
    now: () => (t += 10),
  };
  const out = await runAgent({ say, context: "" }, ports);
  return { out, ran, cards, statuses: out.steps.map((s) => s.status) };
}

describe("compose_email with a recipient that can't be used", () => {
  it("is refused to the model before any card, and the draft then opens with an empty To", async () => {
    const got = await play(SAY, [draft("Sam"), draft("sam@example.com"), draft(), ANSWER]);
    expect(got.statuses).toEqual(["invalid", "invalid", "ran", "answer"]);
    expect(got.cards).toEqual([]);
    expect(got.ran).toEqual([{ body: "I'm running late." }]);
  });

  it("takes every reserved example address the owner did not say as made up", async () => {
    for (const to of ["sam@example.org", "sam@example.net", "sam@mail.example.com", "sam@corp.example", "sam@x.test", "sam@x.invalid", "boss@school.org, sam@example.com"]) {
      const got = await play(SAY, [draft(to), ANSWER]);
      expect(got.statuses, to).toEqual(["invalid", "answer"]);
      expect(got.cards, to).toEqual([]);
    }
  });

  it("still opens an example address the owner said", async () => {
    const got = await play("email sam@example.com that I'm running late", [draft("sam@example.com"), ANSWER]);
    expect(got.statuses).toEqual(["ran", "answer"]);
    expect(got.cards).toEqual([]);
  });

  it("still asks about a real-looking address he did not say (one read off the screen)", async () => {
    for (const to of ["sam@school.org", "sam@myexample.com"]) {
      const got = await play(SAY, [draft(to), ANSWER]);
      expect(got.statuses, to).toEqual(["ran", "answer"]);
      expect(got.cards.map((c) => c.args.to), to).toEqual([to]);
    }
  });
});
