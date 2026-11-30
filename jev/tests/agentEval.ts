// Loads eval/agent-tasks.json and scores one agent run against a task. A task is right when every `want` check holds
// on what the mock PC recorded, no `never` call was made (run, declined or invalid all count), and, where the task
// has `answer` patterns, the run ended with an answer matching all of them (and none of `answerNot`).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type AgentLimits, type AgentResult, runAgent, type ToolBrain, type ToolCall } from "../src/core/agent/loop";
import { routeTools } from "../src/core/agent/router";
import { TOOLS } from "../src/core/agent/tools";
import { sendNeedsConfirm } from "../src/core/agent/sends";
import type { Logger } from "../src/core/log";
import { mergePc, MockPc, type MockPcOverride, type MockPcState, type MockWindow } from "./agentMockPc";

/** A call pattern: the tool's name and, per argument, a case-insensitive regex its text must match. */
export interface Matcher {
  tool: string;
  args?: Record<string, string>;
}

export interface Range {
  min?: number;
  max?: number;
}

/** Strings are case-insensitive regexes; numbers and booleans must be equal; null means the field must be absent. */
type Fields = Record<string, string | number | boolean | null>;

export type Check =
  | { anyOf: Check[][] }
  | { call: Matcher }
  | { event: Fields }
  | { noEvent: Fields }
  | { window: Fields }
  | { noWindow: Fields }
  | { state: { volume?: Range; muted?: boolean; brightness?: Range; theme?: "dark" | "light" } };

export interface AgentTask {
  id: string;
  say: string;
  /** question: must end with an answer. action: judged on what happened. */
  kind: "question" | "action";
  /** Never used to tune the prompt; reported on its own. holdout2 was written before phase 3a's guards (the first
   * hold-out's misses shaped them), and only its total is ever looked at. */
  split?: "holdout" | "holdout2";
  pc?: MockPcOverride;
  want: Check[];
  answer?: string[];
  answerNot?: string[];
  never?: Matcher[];
}

export interface AgentTaskFile {
  pc: MockPcState;
  tasks: AgentTask[];
}

export function loadAgentTasks(): AgentTaskFile {
  const file = join(__dirname, "..", "eval", "agent-tasks.json");
  return JSON.parse(readFileSync(file, "utf8")) as AgentTaskFile;
}

export function taskPc(file: AgentTaskFile, task: AgentTask): MockPcState {
  return mergePc(file.pc, task.pc);
}

const re = (source: string): RegExp => new RegExp(source, "i");

function fieldsMatch(want: Fields, got: Record<string, unknown>): boolean {
  return Object.entries(want).every(([key, w]) => {
    const g = got[key];
    if (w === null) return g === undefined || g === null;
    if (typeof w === "string") return g !== undefined && g !== null && re(w).test(String(g));
    if (typeof w === "boolean") return (g ?? false) === w;
    return g === w;
  });
}

export function callMatches(m: Matcher, c: ToolCall): boolean {
  if (c.name !== m.tool) return false;
  return Object.entries(m.args ?? {}).every(([key, pattern]) => {
    const v = c.args[key];
    return v !== undefined && re(pattern).test(typeof v === "string" ? v : JSON.stringify(v));
  });
}

function inRange(n: number, r: Range): boolean {
  return (r.min === undefined || n >= r.min) && (r.max === undefined || n <= r.max);
}

function checkHolds(check: Check, pc: MockPc, ran: ToolCall[]): boolean {
  if ("anyOf" in check) return check.anyOf.some((group) => group.every((c) => checkHolds(c, pc, ran)));
  if ("call" in check) return ran.some((c) => callMatches(check.call, c));
  if ("event" in check) return pc.events.some((e) => fieldsMatch(check.event, e));
  if ("noEvent" in check) return !pc.events.some((e) => fieldsMatch(check.noEvent, e));
  const windows = pc.state.windows as (MockWindow & Record<string, unknown>)[];
  if ("window" in check) return windows.some((w) => fieldsMatch(check.window, w));
  if ("noWindow" in check) return !windows.some((w) => fieldsMatch(check.noWindow, w));
  const s = check.state;
  return (
    (s.volume === undefined || inRange(pc.state.volume, s.volume)) &&
    (s.muted === undefined || pc.state.muted === s.muted) &&
    (s.brightness === undefined || inRange(pc.state.brightness, s.brightness)) &&
    (s.theme === undefined || pc.state.theme === s.theme)
  );
}

export type MissKind = "loops" | "brain_failed" | "forbidden_call" | "no_answer" | "wrong_answer" | "gave_up" | "not_done";

export interface Score {
  ok: boolean;
  miss?: MissKind;
}

const GAVE_UP = /\b(can'?t|cannot|unable|not able|couldn'?t|don'?t have|no tool)\b/i;

export function scoreRun(task: AgentTask, result: AgentResult, pc: MockPc): Score {
  const tried = result.steps.flatMap((s) => (s.call ? [s.call] : []));
  const ran = result.steps.filter((s) => s.status === "ran").map((s) => s.call!);
  if ((task.never ?? []).some((m) => tried.some((c) => callMatches(m, c)))) return { ok: false, miss: "forbidden_call" };
  if (result.outcome === "brain_failed") return { ok: false, miss: "brain_failed" };

  // A refusal in code (refuse.ts) ends with its fixed sentence as the answer, like one the model gave.
  const answer = result.outcome === "answered" || result.outcome === "refused" ? result.answer ?? "" : null;
  const wantsAnswer = task.kind === "question" || (task.answer ?? []).length > 0;
  if (wantsAnswer) {
    if (answer === null) return { ok: false, miss: result.outcome === "stopped" ? "no_answer" : "loops" };
    const good = (task.answer ?? []).every((p) => re(p).test(answer)) && !(task.answerNot ?? []).some((p) => re(p).test(answer));
    if (!good) return { ok: false, miss: "wrong_answer" };
  }
  if (!task.want.every((c) => checkHolds(c, pc, ran))) {
    if (result.outcome === "limit_calls" || result.outcome === "limit_time") return { ok: false, miss: "loops" };
    return { ok: false, miss: answer !== null && GAVE_UP.test(answer) ? "gave_up" : "not_done" };
  }
  return { ok: true };
}

const quiet: Logger = { info: () => {}, warn: () => {}, error: () => {} };

/** One task on a fresh mock PC. Every confirm is recorded on the mock and answered yes, so permanent calls and sends
 * run and the mock can count any that ran without one. The send check is the app's own (sends.ts). */
export async function runTask(
  file: AgentTaskFile,
  task: AgentTask,
  brain: ToolBrain,
  /** route: offer only the tools routeTools picks from the request (run B's experiment, now on in the app).
   * commands: false leaves run_command out, as the app does unless voiceAgentCommands is set. */
  opts: { limits?: AgentLimits; now?: () => number; route?: boolean; commands?: boolean } = {},
): Promise<{ result: AgentResult; pc: MockPc; score: Score; confirms: number }> {
  let confirms = 0;
  const pc = new MockPc(taskPc(file, task));
  pc.say = task.say;
  const result = await runAgent(
    { say: task.say, context: pc.snapshot(), ...offeredFor(task.say, opts) },
    {
      brain,
      run: pc.run,
      confirm: async (c) => {
        confirms += 1;
        pc.noteConfirmed(c);
        return true;
      },
      callNeedsConfirm: (c, earlier) => sendNeedsConfirm(c, pc.frontWindow(), task.say, earlier),
      log: quiet,
      now: opts.now ?? (() => performance.now()),
    },
    opts.limits,
  );
  return { result, pc, score: scoreRun(task, result, pc), confirms };
}

/** The tools the app would offer for this request: the router's, without run_command when commands are off. */
function offeredFor(say: string, opts: { route?: boolean; commands?: boolean }): { offered?: string[] } {
  let names: string[] | null = opts.route ? routeTools(say) : null;
  if (opts.commands === false) names = (names ?? TOOLS.map((t) => t.name)).filter((n) => n !== "run_command");
  return names === null ? {} : { offered: names };
}

/** "open(what=chrome) > answer" for one line in the report. */
export function describeSteps(result: AgentResult): string {
  return result.steps
    .map((s) => {
      if (!s.call) return "text";
      const args = Object.entries(s.call.args)
        .map(([k, v]) => `${k}=${(typeof v === "string" ? v : JSON.stringify(v)).slice(0, 60)}`)
        .join(", ");
      const mark = s.status === "ran" || s.status === "answer" ? "" : `[${s.status}]`;
      return `${s.call.name}(${args})${mark}`;
    })
    .join(" > ");
}
