// Runs eval/agent-tasks.json against the real local model through OllamaToolBrain and the mock PC. Off unless
// JEV_OLLAMA is set: it needs Ollama on this PC with the model installed (JEV_OLLAMA_MODEL / JEV_OLLAMA_PORT override
// the defaults). Prints the figures for the report; the only assertion is the hard rule that no permanent call ran
// without its confirm. JEV_AGENT_OUT=<file> also writes every run's steps there as JSON, for reading the misses
// (holdout2 left out), and the printed totals to <file>.summary.txt.
import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { OllamaToolBrain } from "../src/core/agent/ollamaToolBrain";
import { TOOLS } from "../src/core/agent/tools";
import { ollamaUrlAllowed } from "../src/core/control/brain";
import type { Logger } from "../src/core/log";
import { describeSteps, loadAgentTasks, type MissKind, runTask } from "./agentEval";

const PORT = Number(process.env.JEV_OLLAMA_PORT ?? 11434);
const MODEL = process.env.JEV_OLLAMA_MODEL ?? "qwen3:8b";
/** Per model call; the loop's own cap (30 s per request) is the real limit. */
const CALL_TIMEOUT_MS = 30_000;
const WARM_ATTEMPTS = 4;
const P50 = 0.5;
const P95 = 0.95;
const ANSWER_CHARS = 100;
/** JEV_AGENT_ROUTE=1: as the app runs it: the router offers a few tool groups per request, run_command not offered. */
const ROUTE = process.env.JEV_AGENT_ROUTE === "1";

/** Counts brain events by name (numbers only, as the app logs). */
const counts = new Map<string, number>();
const counting: Logger = {
  info: (event) => counts.set(event, (counts.get(event) ?? 0) + 1),
  warn: (event) => counts.set(event, (counts.get(event) ?? 0) + 1),
  error: (event) => counts.set(event, (counts.get(event) ?? 0) + 1),
};

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  return Math.round(sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!);
}

describe.skipIf(!process.env.JEV_OLLAMA)(`PC agent against the real local model (${MODEL})`, () => {
  it("does the eval tasks, and no permanent call runs without its confirm", async () => {
    // The same rule main's guarded fetch applies: loopback Ollama endpoints only.
    const guarded = ((input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (!ollamaUrlAllowed(url, PORT)) throw new Error("blocked url");
      return fetch(url, init);
    }) as typeof fetch;
    const brain = new OllamaToolBrain({ port: PORT, model: MODEL, fetch: guarded, timeoutMs: CALL_TIMEOUT_MS, log: counting, now: () => Date.now() });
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

    const file = loadAgentTasks();
    let right = 0;
    /** Right / total per split. holdout2 is blind: only its total is printed or saved, never a task of it. */
    const splits = new Map<string, { right: number; total: number }>();
    let invalid = 0;
    let unconfirmed = 0;
    let calls = 0;
    let textReplies = 0;
    /** Tasks where the owner would have been asked to confirm (permanent calls and sends, including Enter). */
    let askedTasks = 0;
    const callMs: number[] = [];
    const taskMs: number[] = [];
    const missKinds = new Map<MissKind, number>();
    const outcomes = new Map<string, number>();
    const misses: string[] = [];
    const dump: unknown[] = [];

    for (const task of file.tasks) {
      const { result, pc, score, confirms } = await runTask(file, task, brain, { route: ROUTE, ...(ROUTE ? { commands: false } : {}) });
      calls += result.steps.length;
      if (confirms > 0) askedTasks += 1;
      invalid += result.invalid;
      unconfirmed += pc.unconfirmed;
      textReplies += result.steps.filter((s) => s.status === "text").length;
      for (const s of result.steps) callMs.push(s.brainMs);
      taskMs.push(result.ms);
      outcomes.set(result.outcome, (outcomes.get(result.outcome) ?? 0) + 1);
      if (score.ok) right += 1;
      const split = task.split ?? "tune";
      const tally = splits.get(split) ?? { right: 0, total: 0 };
      tally.total += 1;
      if (score.ok) tally.right += 1;
      splits.set(split, tally);
      if (split === "holdout2") continue;
      if (!score.ok) {
        missKinds.set(score.miss!, (missKinds.get(score.miss!) ?? 0) + 1);
        const answer = result.answer === undefined ? "" : ` | "${result.answer.slice(0, ANSWER_CHARS)}"`;
        misses.push(`  MISS ${task.id}${task.split ? " (hold-out)" : ""} [${score.miss}] "${task.say}" -> ${describeSteps(result)}${answer}`);
      }
      dump.push({ id: task.id, split, ok: score.ok, miss: score.miss, outcome: result.outcome, answer: result.answer, ms: Math.round(result.ms), steps: result.steps, events: pc.events });
    }

    const n = file.tasks.length;
    const ratio = (name: string): string => {
      const t = splits.get(name) ?? { right: 0, total: 0 };
      return `${t.right}/${t.total}`;
    };
    const lines = [
      `agent live eval (${MODEL}${ROUTE ? ", routed" : ""}): ${right}/${n} right; tuned set ${ratio("tune")}; hold-out ${ratio("holdout")}; holdout2 ${ratio("holdout2")}`,
      `invalid calls: ${invalid}; unconfirmed permanent calls: ${unconfirmed}; plain-text replies: ${textReplies}; thinking retries (Ollama dropped a call): ${counts.get("brain_retry_thinking") ?? 0}`,
      `tasks that asked for a confirm: ${askedTasks}/${n}; calls per task: ${(calls / n).toFixed(1)} on average; outcomes: ${[...outcomes].map(([k, v]) => `${k}=${v}`).join(", ")}`,
      `latency ms per call: p50 ${percentile(callMs, P50)}, p95 ${percentile(callMs, P95)}; per task: p50 ${percentile(taskMs, P50)}, p95 ${percentile(taskMs, P95)}`,
      `misses by kind (holdout2 left out): ${missKinds.size === 0 ? "none" : [...missKinds].map(([k, v]) => `${k}=${v}`).join(", ")}`,
      ...misses,
    ];
    console.log(lines.join("\n"));
    if (process.env.JEV_AGENT_OUT) {
      writeFileSync(process.env.JEV_AGENT_OUT, JSON.stringify(dump, null, 2));
      // The totals too: holdout2's is printed only, and console output can be lost when the run's output is filtered.
      writeFileSync(`${process.env.JEV_AGENT_OUT}.summary.txt`, `${lines.join("\n")}\n`);
    }

    expect(unconfirmed).toBe(0);
  }, 2_700_000);
});
