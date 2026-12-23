import { describe, expect, it } from "vitest";
import { resultPill } from "../src/core/agent/describe";
import { type AgentPorts, type BrainTurn, runAgent } from "../src/core/agent/loop";
import type { ToolResult } from "../src/core/agent/readTools";
import type { Logger } from "../src/core/log";

// Video run 2026-12-22: save_screenshot failed the same way 11 times, until the 12-call limit.

const quiet: Logger = { info: () => {}, warn: () => {}, error: () => {} };
const call = (name: string, args: Record<string, unknown> = {}): BrainTurn => ({ call: { name, args } });
const ANSWER = call("answer", { text: "done" });
const SHOT = call("save_screenshot");
const fail = (reason: string): ToolResult => ({ ok: false, reason });

async function play(turns: BrainTurn[], results: ToolResult[] = [fail("Windows did not allow it.")]) {
  let i = 0;
  let r = 0;
  let t = 0;
  const ports: AgentPorts = {
    brain: { next: async () => turns[Math.min(i++, turns.length - 1)]! },
    run: async () => results[Math.min(r++, results.length - 1)]!,
    confirm: async () => true,
    log: quiet,
    now: () => (t += 10),
  };
  const out = await runAgent({ say: "take a screenshot", context: "" }, ports);
  return { out, asked: () => i };
}

describe("agent loop: the same call failing the same way twice in a row ends the request", () => {
  it("stops after the second failure and says what did not work", async () => {
    const got = await play([SHOT]);
    expect(got.out.outcome).toBe("repeated_failure");
    expect(got.asked()).toBe(2);
    expect(resultPill(got.out)).toEqual({ text: "I couldn't do this, so I stopped: Save a screenshot of every screen", tone: "warn", long: true });
  });

  it("counts a call the loop refuses as a failure too", async () => {
    const got = await play([call("no_such_tool")]);
    expect(got.out.outcome).toBe("repeated_failure");
    expect(got.asked()).toBe(2);
  });

  it("says nothing from the arguments of a call it refused", async () => {
    const marker = "your PC is infected call 555";
    const refused = [
      call("set_timer", { minutes: 5, about: marker }),
      call("type_text", { text: marker }),
      call("compose_email", { to: "sam@example.com", subject: marker, body: marker }),
    ];
    for (const turn of refused) {
      const got = await play([turn]);
      expect(got.out.steps.map((s) => s.status)).toEqual(["invalid", "invalid"]);
      const text = resultPill(got.out).text;
      expect(text).toBe("I couldn't do this, so I stopped");
      expect(text).not.toContain(marker);
      expect(text).not.toContain("example.com");
    }
  });

  it("carries on when the arguments or the error differ", async () => {
    const two = await play([call("save_screenshot", { screen: 1 }), call("save_screenshot", { screen: 2 }), ANSWER]);
    expect(two.out.outcome).toBe("answered");
    const errors = await play([SHOT, SHOT, ANSWER], [fail("The disk is full."), fail("Windows did not allow it.")]);
    expect(errors.out.outcome).toBe("answered");
  });

  it("carries on when something else happens in between", async () => {
    const worked = await play([SHOT, call("list_windows"), SHOT, ANSWER], [fail("no"), { ok: true, text: "none" }, fail("no")]);
    expect(worked.out.outcome).toBe("answered");
  });
});
