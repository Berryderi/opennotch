// The voice path with the agent on, against the real local model: the planner first (it should refuse a question),
// then the agent driver, every call at one context size. Off unless JEV_OLLAMA is set (GPU under 30 % first). The read
// tools are fakes with fixed facts, so nothing from this PC is read or printed. Prints per request: planner and agent
// time, how many calls, what the pill shows (its length and reading time), and the context size Ollama has loaded.
import { describe, expect, it } from "vitest";
import { AgentDriver } from "../src/control/agentVoice";
import { readSlot } from "../src/control/agentRunner";
import { AGENT_CONTEXT_TOKENS, OllamaToolBrain } from "../src/core/agent/ollamaToolBrain";
import type { ToolResult } from "../src/core/agent/readTools";
import { OllamaBrain, ollamaUrlAllowed } from "../src/core/control/brain";
import { planWithBrain } from "../src/core/control/planner";
import { numberScreens } from "../src/core/control/screens";
import type { Logger } from "../src/core/log";

const PORT = Number(process.env.JEV_OLLAMA_PORT ?? 11434);
const MODEL = process.env.JEV_OLLAMA_MODEL ?? "qwen3:8b";
const CALL_TIMEOUT_MS = 30_000;
const SCREENS = numberScreens([
  { id: 2, primary: true, bounds: { x: 0, y: 0, w: 1920, h: 1080 }, work: { x: 0, y: 0, w: 1920, h: 1040 } },
  { id: 1, primary: false, bounds: { x: 1920, y: 0, w: 1920, h: 1080 }, work: { x: 1920, y: 0, w: 1920, h: 1040 } },
]);
const FAKE_FACTS: Record<string, string> = {
  system_info: "Disk space:\nC: 83.2 GB free of 476.3 GB (17% free)\nD: 812.0 GB free of 931.5 GB (87% free)\nCPU load: 41% over 0.5 s, 16 logical cores. Busiest apps: chrome 18%, Code 9%, Discord 4%.",
  list_windows: '3 open windows, front first:\n1. Code: "main.ts - jev-launcher" (screen 1, in front)\n2. chrome: "YouTube - lo-fi beats" (screen 2)\n3. Discord: "#general" (screen 2)',
};
const QUESTIONS = ["how much space is left on c", "what's open on my second screen"];
const quiet: Logger = { info: () => {}, warn: () => {}, error: () => {} };

describe.skipIf(!process.env.JEV_OLLAMA)(`voice path with the agent on, real local model (${MODEL})`, () => {
  it("the planner refuses, the agent answers, and the model stays loaded at one context size", async () => {
    const guarded = ((input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (!ollamaUrlAllowed(url, PORT)) throw new Error("blocked url");
      return fetch(url, init);
    }) as typeof fetch;
    const deps = { port: PORT, model: MODEL, fetch: guarded, timeoutMs: CALL_TIMEOUT_MS, log: quiet, now: () => Date.now() };
    const planner = new OllamaBrain({ ...deps, contextTokens: AGENT_CONTEXT_TOKENS });
    const agentBrain = new OllamaToolBrain(deps);
    const warmStart = Date.now();
    await planner.warm();
    console.log(`warm at ${AGENT_CONTEXT_TOKENS}: ${Date.now() - warmStart} ms`);
    try {
      for (const say of QUESTIONS) {
        const planStart = Date.now();
        const steps = await planWithBrain(say, { screens: 2, head: false, layout: SCREENS }, planner);
        const planMs = Date.now() - planStart;
        const ran: string[] = [];
        const result = await new Promise<{ text: string; ms: number; agentMs: number }>((resolve) => {
          const agentStart = Date.now();
          const driver = new AgentDriver({
            brain: agentBrain,
            slots: { read: readSlot(async (name): Promise<ToolResult> => (ran.push(name), { ok: true, text: FAKE_FACTS[name] ?? "Nothing found." })) },
            readAsks: () => false,
            helper: {
              windows: async () => [{ hwnd: 1, pid: 1, process: "Code", title: "main.ts - jev-launcher", rect: { x: 0, y: 0, w: 1900, h: 1000 }, minimized: false, maximized: true, elevated: false, foreground: true }],
              pointer: async () => ({ x: 5, y: 5 }),
            },
            screens: () => SCREENS,
            every: (ms, fn) => {
              const t = setInterval(fn, ms);
              return () => clearInterval(t);
            },
            after: (ms, fn) => {
              const t = setTimeout(fn, ms);
              return () => clearTimeout(t);
            },
            now: () => Date.now(),
            log: quiet,
            changed: () => {},
            finished: (pill) => resolve({ text: pill.text, ms: pill.ms, agentMs: Date.now() - agentStart }),
          });
          driver.start(say);
        });
        console.log(
          `"${say}": planner ${steps === null || steps.length === 0 ? "refused" : `planned ${steps.length} steps`} in ${planMs} ms; ` +
            `agent ${result.agentMs} ms, tools [${ran.join(", ")}]; pill ${result.text.length} chars, shown ${result.ms} ms: ${result.text}`,
        );
        expect(result.text.length).toBeGreaterThan(0);
      }
      const ps = (await (await fetch(`http://127.0.0.1:${PORT}/api/ps`)).json()) as { models: { name: string; context_length?: number }[] };
      console.log(`loaded: ${ps.models.map((m) => `${m.name} ctx=${m.context_length}`).join("; ")}`);
      expect(ps.models.find((m) => m.name === MODEL)?.context_length).toBe(AGENT_CONTEXT_TOKENS);
    } finally {
      await planner.unload();
    }
  }, 120_000);
});
