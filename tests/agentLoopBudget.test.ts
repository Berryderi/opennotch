import { describe, expect, it } from "vitest";
import { AGENT_HISTORY_CHARS, AGENT_RESULT_CHARS, CHARS_PER_TOKEN, fitHistory, historyChars, LEFT_OUT } from "../src/core/agent/budget";
import { type AgentMessage, type AgentPorts, type BrainTurn, runAgent, type ToolBrain } from "../src/core/agent/loop";
import { AGENT_CONTEXT_TOKENS, MAX_REPLY_TOKENS } from "../src/core/agent/ollamaToolBrain";
import { TOOLS } from "../src/core/agent/tools";

const sys: AgentMessage = { role: "system", content: "S".repeat(1500) };
const user: AgentMessage = { role: "user", content: "Request: summarize my notes\n\nThe PC right now:\n" + "W".repeat(2500) };
const pair = (i: number, size: number): AgentMessage[] => [
  { role: "assistant", call: { name: "read_file", args: { path: `C:\\a${i}.txt` } } },
  { role: "tool", name: "read_file", content: `${i}:` + "x".repeat(size) },
];

describe("context budget", () => {
  it("fits the tool list, the history budget and the reply in the model's context, counted at a cautious 3 characters a token", () => {
    const toolChars = JSON.stringify(TOOLS.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.params } }))).length;
    const templateRoom = 300;
    expect(CHARS_PER_TOKEN).toBeLessThanOrEqual(3);
    expect(Math.ceil(toolChars / CHARS_PER_TOKEN) + Math.ceil(AGENT_HISTORY_CHARS / CHARS_PER_TOKEN) + MAX_REPLY_TOKENS + templateRoom).toBeLessThanOrEqual(AGENT_CONTEXT_TOKENS);
  });

  it("leaves a conversation that fits alone", () => {
    const msgs = [sys, user, ...pair(1, 500)];
    expect(fitHistory(msgs, AGENT_HISTORY_CHARS)).toEqual(msgs);
  });

  it("cuts the oldest tool results first until it fits, and never the system prompt, the request or a call", () => {
    const msgs = [sys, user, ...pair(1, 1990), ...pair(2, 1990), ...pair(3, 1990), ...pair(4, 1990), ...pair(5, 1990), ...pair(6, 1990)];
    expect(historyChars(msgs)).toBeGreaterThan(AGENT_HISTORY_CHARS);
    const fit = fitHistory(msgs, AGENT_HISTORY_CHARS);
    expect(historyChars(fit)).toBeLessThanOrEqual(AGENT_HISTORY_CHARS);
    expect(fit[0]).toEqual(sys);
    expect(fit[1]).toEqual(user);
    expect(fit.length).toBe(msgs.length);
    const results = fit.filter((m) => m.role === "tool").map((m) => (m.role === "tool" ? m.content : ""));
    expect(results[0]).toBe(LEFT_OUT);
    expect(results[results.length - 1]!.startsWith("6:")).toBe(true);
    // Oldest first: once a result is kept, every later one is kept too.
    const firstKept = results.findIndex((r) => r !== LEFT_OUT);
    expect(results.slice(firstKept).every((r) => r !== LEFT_OUT)).toBe(true);
    for (let i = 0; i < fit.length; i += 1) if (msgs[i]!.role === "assistant") expect(fit[i]).toEqual(msgs[i]);
  });

  it("keeps the system prompt and the request whole even when they alone are over the budget", () => {
    const big: AgentMessage = { role: "user", content: "R".repeat(AGENT_HISTORY_CHARS * 2) };
    const fit = fitHistory([sys, big, ...pair(1, 100)], AGENT_HISTORY_CHARS);
    expect(fit[0]).toEqual(sys);
    expect(fit[1]).toEqual(big);
  });

  it("does not change the conversation it was given", () => {
    const msgs = [sys, user, ...pair(1, 9000), ...pair(2, 9000)];
    const copy = structuredClone(msgs);
    fitHistory(msgs, AGENT_HISTORY_CHARS);
    expect(msgs).toEqual(copy);
  });
});

describe("agent loop: what the model is shown stays in budget", () => {
  it("caps each tool result at about 2,000 characters and keeps every request under the history budget", async () => {
    const seen: AgentMessage[][] = [];
    let i = 0;
    const brain: ToolBrain = {
      next: async ({ messages }): Promise<BrainTurn> => {
        seen.push(messages.map((m) => ({ ...m })));
        i += 1;
        return i < 10 ? { call: { name: "read_file", args: { path: `C:\\a${i}.txt` } } } : { call: { name: "answer", args: { text: "done" } } };
      },
    };
    let t = 0;
    const ports: AgentPorts = {
      brain,
      run: async () => ({ ok: true, text: "y".repeat(10_000) }),
      confirm: async () => true,
      log: { info: () => {}, warn: () => {}, error: () => {} },
      now: () => (t += 10),
    };
    const out = await runAgent({ say: "read my files", context: "Screens: 1." }, ports);
    expect(out.outcome).toBe("answered");
    for (const msgs of seen) {
      expect(historyChars(msgs)).toBeLessThanOrEqual(AGENT_HISTORY_CHARS);
      expect(msgs[0]!.role).toBe("system");
      expect(msgs[1]!.role === "user" && msgs[1]!.content).toContain("read my files");
      for (const m of msgs) if (m.role === "tool") expect(m.content.length).toBeLessThanOrEqual(AGENT_RESULT_CHARS);
    }
    const last = seen[seen.length - 1]!;
    const lastTool = last[last.length - 1]!;
    expect(lastTool.role === "tool" && lastTool.content.startsWith("y")).toBe(true);
  });
});
