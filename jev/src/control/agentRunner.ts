// The PC agent's one ToolRunner, composed from a slot per risk class (brief agent-wire, 2026-11-12): the read tools
// today (agentReadTools.ts), the undoable and permanent runners when they land. Which tools have a runner is decided
// here and only here (`offered`): a tool without one answers NOT_IN_APP. Each slot may hold only tools of its own
// risk class from tools.ts, so a permanent tool can never be filed under a slot that is not gated. The confirm gate
// itself stays in the loop.
import { READ_TOOL_NAMES, type ToolResult, type ToolRunner } from "../core/agent/readTools";
import { type ToolRisk, toolByName } from "../core/agent/tools";
import type { ToolCall } from "../core/agent/loop";
import { ACT_READ_TOOLS, ACT_UNDOABLE_TOOLS, type AgentActRunner, type ConfirmedWindow } from "./agentActTools";
import { PERM_TOOL_NAMES, type AgentPermRunner, type ShownWindow } from "./agentPermTools";
import { MORE_PERM_TOOLS, MORE_READ_TOOLS, MORE_UNDOABLE_TOOLS } from "./agentMoreTools";

export const NOT_IN_APP = "that tool is not in the app yet";

/** The tools one runner covers. */
export interface RunnerSlot {
  tools: readonly string[];
  run: ToolRunner;
}

export type RunnerSlots = Partial<Record<ToolRisk, RunnerSlot>>;

/** The read tools' runner (agentReadTools) as a slot. */
export function readSlot(run: ToolRunner): RunnerSlot {
  return { tools: READ_TOOL_NAMES, run };
}

const RISKS: readonly ToolRisk[] = ["read", "undoable", "permanent"];

/**
 * The slots plus the act runner's start-of-request call (it clears the window pin), and its hand-over of the window
 * the owner confirmed a send for (agentActTools' confirmedWindow).
 */
export type AgentSlots = RunnerSlots & {
  newRequest?: (earlier?: readonly { name: string; result: string }[]) => void;
  confirmedWindow?: (call: ToolCall, win: ConfirmedWindow) => void;
  /** The permanent runner's hand-over of the window close_window's confirm showed (agentPermTools). */
  windowToClose?: (call: ToolCall, win: ShownWindow) => void;
};

/**
 * The app's runners in their slots (main.ts): the read tools, plus list_folder on the act runner (a read that shares
 * make_folder's folder rules); the act runner's undoable tools; the permanent tools; run_command only with commands on.
 * The added tools (agentMoreTools) join each slot by their own risk class.
 */
export function appSlots(p: { read: ToolRunner; act: AgentActRunner; perm: AgentPermRunner; more: ToolRunner; commands: boolean }): AgentSlots {
  const act: ToolRunner = (name, args) => p.act(name, args);
  const toMore = (names: readonly string[], other: ToolRunner): ToolRunner => (name, args) => (names.includes(name) ? p.more(name, args) : other(name, args));
  const reads: ToolRunner = toMore(MORE_READ_TOOLS, (name, args) => ((ACT_READ_TOOLS as readonly string[]).includes(name) ? act(name, args) : p.read(name, args)));
  // What find_files and list_folder return is what open may then take by path (agentActTools).
  const read: ToolRunner = async (name, args) => {
    const result = await reads(name, args);
    if (result.ok) p.act.listed?.(name, result.text);
    return result;
  };
  const slots = agentSlots(
    {
      read: { tools: [...READ_TOOL_NAMES, ...ACT_READ_TOOLS, ...MORE_READ_TOOLS], run: read },
      undoable: { tools: [...ACT_UNDOABLE_TOOLS, ...MORE_UNDOABLE_TOOLS], run: toMore(MORE_UNDOABLE_TOOLS, act) },
      permanent: { tools: [...PERM_TOOL_NAMES, ...MORE_PERM_TOOLS], run: toMore(MORE_PERM_TOOLS, p.perm) },
    },
    { commands: p.commands },
  );
  return {
    ...slots,
    newRequest: (earlier) => p.act.newRequest(earlier),
    confirmedWindow: (call, win) => p.act.confirmedWindow(call, win),
    windowToClose: (call, win) => p.perm.windowToClose(call, win),
  };
}

/**
 * The slots the app offers: run_command and start_claude only with the voiceAgentCommands setting. Off, they are not in
 * `offered` at all, so the model never sees them (Andrei allowed confirmed commands on 2026-11-11; this keeps them off until he opts in).
 */
export function agentSlots(slots: RunnerSlots, opts: { commands: boolean }): RunnerSlots {
  if (opts.commands || !slots.permanent) return slots;
  const { permanent, ...rest } = slots;
  const tools = permanent.tools.filter((name) => name !== "run_command" && name !== "start_claude");
  return tools.length > 0 ? { ...rest, permanent: { ...permanent, tools } } : rest;
}

export function composeRunner(slots: RunnerSlots): { run: ToolRunner; offered: readonly string[] } {
  const byTool = new Map<string, ToolRunner>();
  for (const risk of RISKS) {
    const slot = slots[risk];
    if (!slot) continue;
    for (const name of slot.tools) {
      if (name === "answer") throw new Error("agent runner: answer ends the loop, it has no runner");
      const spec = toolByName(name);
      if (!spec) throw new Error(`agent runner: unknown tool in the ${risk} slot`);
      if (spec.risk !== risk) throw new Error(`agent runner: a ${spec.risk} tool can't go in the ${risk} slot`);
      byTool.set(name, slot.run);
    }
  }
  const run: ToolRunner = async (name, args): Promise<ToolResult> => {
    const runner = byTool.get(name);
    if (!runner) return { ok: false, reason: toolByName(name) ? NOT_IN_APP : "there is no tool with that name." };
    try {
      return await runner(name, args);
    } catch {
      // The error's own text may hold what was read from the screen or a file.
      return { ok: false, reason: "that tool failed." };
    }
  };
  return { run, offered: [...byTool.keys(), "answer"] };
}
