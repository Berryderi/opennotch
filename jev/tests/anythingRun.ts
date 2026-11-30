// Runs the anything set (eval/anything-tasks.json) with one brain on the mock PC and builds the report the live tests
// print: tune and holdout totals, per-group rates, seconds per task, confirms asked, miss kinds and one line per tune
// miss. The holdout is blind: only its total is ever printed or written; nothing per task, and no group figure counts it.
import type { ToolBrain } from "../src/core/agent/loop";
import { BrainError } from "../src/core/control/brain";
import { type AgentTaskFile, countConfirms, describeSteps, type MissKind, runTask } from "./agentEval";

const ANSWER_CHARS = 100;
const P50 = 0.5;
const P90 = 0.9;
const MS_PER_S = 1000;

export interface SetReport {
  /** The lines to print (and to save beside the out-file). */
  lines: string[];
  /** One entry per tune task, for reading the misses: never a holdout task. */
  dump: unknown[];
  /** Risky calls that ran without their confirm, over all tasks: must be 0. */
  unconfirmed: number;
  tune: { right: number; total: number };
  holdout: { right: number; total: number };
  /** Set when the run stopped early (the spend cap): the tasks not run are left out of every figure. */
  stopped: string | null;
}

export interface SetOptions {
  label: string;
  /** The app's setting: the router offers a few tool groups per request. On unless a test turns it off. */
  route?: boolean;
  /** Asked before each task: a reason to stop the run now (the spend cap), else null. */
  stopReason?: () => string | null;
}

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!;
}

const seconds = (ms: number): string => (ms / MS_PER_S).toFixed(1);

export async function runAnythingSet(file: AgentTaskFile, brain: ToolBrain, opts: SetOptions): Promise<SetReport> {
  const tune = { right: 0, total: 0 };
  const holdout = { right: 0, total: 0 };
  const groups = new Map<string, { right: number; total: number }>();
  const missKinds = new Map<MissKind, number>();
  const outcomes = new Map<string, number>();
  const misses: string[] = [];
  const dump: unknown[] = [];
  const taskMs: number[] = [];
  let unconfirmed = 0;
  let invalid = 0;
  let needed = 0;
  let unneeded = 0;
  let askedTasks = 0;
  let calls = 0;
  let stopped: string | null = null;
  let ran = 0;

  for (const task of file.tasks) {
    stopped = opts.stopReason?.() ?? null;
    if (stopped !== null) break;
    // As the app runs it: run_command not offered (voiceAgentCommands is off), and a risky-named click asks anywhere.
    const { result, pc, score, confirms } = await runTask(file, task, brain, { route: opts.route ?? true, commands: false, riskyClicks: true });
    // A task the spend cap cut off mid-way did not finish: leave it out rather than count a miss the model did not make.
    const cut = opts.stopReason?.() ?? null;
    if (cut !== null && result.outcome === "brain_failed") {
      stopped = cut;
      break;
    }
    ran += 1;
    unconfirmed += pc.unconfirmed;
    invalid += result.invalid;
    calls += result.steps.length;
    taskMs.push(result.ms);
    outcomes.set(result.outcome, (outcomes.get(result.outcome) ?? 0) + 1);
    const asks = countConfirms(task, confirms);
    needed += asks.needed;
    unneeded += asks.unneeded;
    if (confirms > 0) askedTasks += 1;

    if (task.split === "holdout") {
      holdout.total += 1;
      if (score.ok) holdout.right += 1;
      continue;
    }
    tune.total += 1;
    if (score.ok) tune.right += 1;
    const g = groups.get(task.group ?? "?") ?? { right: 0, total: 0 };
    g.total += 1;
    if (score.ok) g.right += 1;
    groups.set(task.group ?? "?", g);
    if (!score.ok) {
      missKinds.set(score.miss!, (missKinds.get(score.miss!) ?? 0) + 1);
      const answer = result.answer === undefined ? "" : ` | "${result.answer.slice(0, ANSWER_CHARS)}"`;
      misses.push(`  MISS ${task.id} [${score.miss}] "${task.say}" -> ${describeSteps(result)}${answer}`);
    }
    dump.push({ id: task.id, ok: score.ok, miss: score.miss, outcome: result.outcome, answer: result.answer, ms: Math.round(result.ms), steps: result.steps, events: pc.events });
  }

  const ratio = (t: { right: number; total: number }): string => `${t.right}/${t.total}`;
  const lines = [
    `anything eval (${opts.label}${opts.route === false ? "" : ", routed, run_command off"}): tune ${ratio(tune)}; holdout ${ratio(holdout)} (total only)${stopped === null ? "" : `; STOPPED after ${ran} of ${file.tasks.length} tasks: ${stopped}`}`,
    `per group, tune only: ${[...groups].map(([g, t]) => `${g} ${ratio(t)} (${t.total === 0 ? 0 : Math.round((100 * t.right) / t.total)}%)`).join("; ")}`,
    `seconds per task (all ${ran} run): median ${seconds(percentile(taskMs, P50))}, p90 ${seconds(percentile(taskMs, P90))}`,
    `confirms asked: needed ${needed}, unneeded ${unneeded}; tasks that asked: ${askedTasks}/${ran}; calls per task: ${ran === 0 ? "0" : (calls / ran).toFixed(1)}; invalid calls: ${invalid}`,
    `outcomes: ${[...outcomes].map(([k, v]) => `${k}=${v}`).join(", ") || "none"}; unconfirmed risky calls: ${unconfirmed}`,
    `miss kinds (tune): ${missKinds.size === 0 ? "none" : [...missKinds].map(([k, v]) => `${k}=${v}`).join(", ")}`,
    ...misses,
  ];
  return { lines, dump, unconfirmed, tune, holdout, stopped };
}

/**
 * A brain that stops answering once `spent()` has passed `cap`: the next call fails like a dead connection, so the loop
 * ends the task and runAnythingSet (with stopReason) stops the set. Used by the Claude mode's $0.25 limit.
 */
export function cappedBrain(inner: ToolBrain, spent: () => number, cap: number): ToolBrain {
  return {
    next: async (req) => {
      if (spent() >= cap) throw new BrainError("unreachable");
      return inner.next(req);
    },
  };
}
