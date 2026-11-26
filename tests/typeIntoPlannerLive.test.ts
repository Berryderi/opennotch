// Item 2 (2026-11-25): what the real planner does with "type where he says" phrases the grammar hands it. Off unless
// JEV_TYPE_LIVE is set (Ollama on loopback with qwen3:8b). One model call per phrase plus the warm-up. Prints each
// validated plan (or why it was refused) and writes the lines to JEV_TYPE_OUT when set. The one hard rule asserted:
// every accepted plan types only words that were said.
import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type Brain, OllamaBrain, ollamaUrlAllowed } from "../src/core/control/brain";
import { planWithBrain, validatePlan } from "../src/core/control/planner";
import { typedTextFromUtterance } from "../src/core/control/text";
import type { Logger } from "../src/core/log";

const PORT = Number(process.env.JEV_OLLAMA_PORT ?? 11434);
const MODEL = process.env.JEV_OLLAMA_MODEL ?? "qwen3:8b";
const TIMEOUT_MS = 30_000;
const quiet: Logger = { info: () => {}, warn: () => {}, error: () => {} };
const CTX = { screens: 2, head: false };

/** Phrases the grammar does not read itself, or hands over when no window of that name is open. */
const PHRASES = [
  "type hello in discord",
  "write hello in notepad",
  "put cats in the search box",
  "search for cats in the search box",
  "click on the search box and write cats",
];

describe.skipIf(!process.env.JEV_TYPE_LIVE)(`type-into phrases on the real planner (${MODEL})`, () => {
  it("plans each phrase; accepted plans type only said words", async () => {
    const guarded = ((input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (!ollamaUrlAllowed(url, PORT)) throw new Error("blocked url");
      return fetch(url, init);
    }) as typeof fetch;
    const brain = new OllamaBrain({ port: PORT, model: MODEL, fetch: guarded, timeoutMs: TIMEOUT_MS, log: quiet, now: () => Date.now() });
    expect(await brain.status()).toEqual({ ok: true, model: MODEL });
    await brain.warm();
    const lines: string[] = [];
    for (const say of PHRASES) {
      let raw: unknown;
      const recording: Brain = { ask: async (req) => (raw = await brain.ask(req)) };
      const started = Date.now();
      const steps = await planWithBrain(say, CTX, recording);
      const check = validatePlan(raw, say, CTX);
      const line = `${JSON.stringify(say)} -> ${steps ? JSON.stringify(steps) : `refused (${check.ok ? "pin" : check.reason}) raw ${JSON.stringify(raw)}`} ${Date.now() - started} ms`;
      lines.push(line);
      console.log(line);
      for (const s of steps ?? []) if (s.op === "type") expect(typedTextFromUtterance(s.text, say)).toBe(true);
    }
    if (process.env.JEV_TYPE_OUT) writeFileSync(process.env.JEV_TYPE_OUT, `${lines.join("\n")}\n`);
  }, 240_000);
});
