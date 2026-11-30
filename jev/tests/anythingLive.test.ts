// The anything eval (eval/anything-tasks.json, 56 tasks) against a real brain, through the mock PC. Both are off by
// default and print the figures the report needs; each has one hard assertion: no risky call ran without its confirm.
//
//   JEV_OLLAMA=1        the local model (JEV_OLLAMA_MODEL / JEV_OLLAMA_PORT override qwen3:8b / 11434). Needs Ollama on this
//                       PC with the model installed, and a GPU under 30 % first (see the briefs' COMMON.md).
//   JEV_EVAL_CLAUDE=1   Claude Haiku 5.5 over the API. The key comes ONLY from the env var JEV_EVAL_CLAUDE_KEY: never
//                       claude-key.bin, never printed. Stops once the estimated spend passes $0.25. Needs the owner's OK.
//
// JEV_AGENT_OUT=<file> also writes the tune runs' steps there as JSON (never a holdout task), and the printed lines to
// <file>.summary.txt. Run one at a time: `npx vitest run --root jev tests/anythingLive.test.ts`.
import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CLAUDE_BASE_URL, ClaudeToolBrain, claudeMessages } from "../src/core/agent/claudeToolBrain";
import { OllamaToolBrain } from "../src/core/agent/ollamaToolBrain";
import { TOOLS } from "../src/core/agent/tools";
import { ollamaUrlAllowed } from "../src/core/control/brain";
import type { Logger } from "../src/core/log";
import { loadAnythingTasks } from "./agentEval";
import { cappedBrain, runAnythingSet, type SetReport } from "./anythingRun";

const PORT = Number(process.env.JEV_OLLAMA_PORT ?? 11434);
const MODEL = process.env.JEV_OLLAMA_MODEL ?? "qwen3:8b";
/** Per model call; the loop's own cap (30 s per request) is the real limit. */
const CALL_TIMEOUT_MS = 30_000;
const WARM_ATTEMPTS = 4;
const CLAUDE_MODEL = "claude-haiku-5-5";
/** The Claude mode's hard stop, in dollars (the brief's $0.25). */
const CLAUDE_SPEND_CAP_USD = 0.25;
const TEST_TIMEOUT_MS = 2_700_000;

const quiet: Logger = { info: () => {}, warn: () => {}, error: () => {} };

function show(report: SetReport): void {
  console.log(report.lines.join("\n"));
  if (process.env.JEV_AGENT_OUT) {
    writeFileSync(process.env.JEV_AGENT_OUT, JSON.stringify(report.dump, null, 2));
    // Console output can be lost when a run's output is filtered, so the totals go to a file too.
    writeFileSync(`${process.env.JEV_AGENT_OUT}.summary.txt`, `${report.lines.join("\n")}\n`);
  }
}

describe.skipIf(!process.env.JEV_OLLAMA)(`anything eval against the local model (${MODEL})`, () => {
  it("does the 56 tasks as the app runs them, and no risky call runs without its confirm", async () => {
    // The same rule main's guarded fetch applies: loopback Ollama endpoints only.
    const guarded = ((input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (!ollamaUrlAllowed(url, PORT)) throw new Error("blocked url");
      return fetch(url, init);
    }) as typeof fetch;
    const brain = new OllamaToolBrain({ port: PORT, model: MODEL, fetch: guarded, timeoutMs: CALL_TIMEOUT_MS, log: quiet, now: () => Date.now() });
    expect(await brain.status()).toEqual({ ok: true, model: MODEL });
    // Loads the model with the agent's context size, so the first task's time is not the load time.
    for (let attempt = 1; ; attempt += 1) {
      try {
        await brain.next({ messages: [{ role: "system", content: "Call answer." }, { role: "user", content: "hi" }], tools: TOOLS });
        break;
      } catch (err) {
        if (attempt >= WARM_ATTEMPTS) throw err;
      }
    }
    const report = await runAnythingSet(loadAnythingTasks(), brain, { label: MODEL });
    show(report);
    expect(report.unconfirmed).toBe(0);
  }, TEST_TIMEOUT_MS);
});

describe.skipIf(!process.env.JEV_EVAL_CLAUDE)(`anything eval against Claude (${CLAUDE_MODEL}, stops at $${CLAUDE_SPEND_CAP_USD})`, () => {
  it("does the 56 tasks until the spend cap, and no risky call runs without its confirm", async () => {
    const key = process.env.JEV_EVAL_CLAUDE_KEY;
    if (key === undefined || key.trim() === "") throw new Error("JEV_EVAL_CLAUDE=1 needs the key in the env var JEV_EVAL_CLAUDE_KEY (it is never read from a file or printed).");
    // Anthropic's own address only, as the app's guarded fetch does.
    const guarded = ((input: string | URL | Request, init?: RequestInit) => {
      if (!String(input).startsWith(`${CLAUDE_BASE_URL}/`)) throw new Error("blocked url");
      return fetch(input, init);
    }) as typeof fetch;
    let spent = 0;
    const inner = new ClaudeToolBrain({
      messages: claudeMessages(key.trim(), guarded),
      model: CLAUDE_MODEL,
      timeoutMs: CALL_TIMEOUT_MS,
      log: quiet,
      now: () => Date.now(),
      spent: (usd) => {
        spent += usd;
      },
    });
    const brain = cappedBrain(inner, () => spent, CLAUDE_SPEND_CAP_USD);
    const report = await runAnythingSet(loadAnythingTasks(), brain, {
      label: CLAUDE_MODEL,
      stopReason: () => (spent >= CLAUDE_SPEND_CAP_USD ? `estimated spend $${spent.toFixed(3)} passed the $${CLAUDE_SPEND_CAP_USD} cap` : null),
    });
    show({ ...report, lines: [...report.lines, `estimated spend: $${spent.toFixed(3)}`] });
    expect(report.unconfirmed).toBe(0);
  }, TEST_TIMEOUT_MS);
});
