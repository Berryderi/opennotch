// Shared setup for the more-tools runner tests: fakes for every port, and what was logged and done.
import type { Logger } from "../src/core/log";
import { type AgentMessage, type AgentPorts, type BrainTurn, runAgent, type ToolBrain, type ToolCall } from "../src/core/agent/loop";
import { agentMoreTools, type AgentMoreDeps, type ClipboardNow } from "../src/control/agentMoreTools";
import { AgentTimers } from "../src/core/agent/timers";

/** The wave-1 helper commands (issue #35) for tests that build their own helper: no radio, nothing playing. */
export const NO_RADIO_OR_MEDIA = {
  radio: async () => ({ ok: true, on: null }) as const,
  mediaSession: async () => ({ done: false, now: null }),
};

export function moreSetup(over: Partial<AgentMoreDeps> = {}) {
  const logged: { event: string; data: Record<string, unknown> }[] = [];
  const push = (event: string, data: Record<string, unknown> = {}) => void logged.push({ event, data });
  const log: Logger = { info: push, warn: push, error: push };
  const opened: { url: string; profileDir: string | null }[] = [];
  /** The fake clipboard: what it holds, how many writes reached it, and whether Windows refuses them. */
  const clip: { now: ClipboardNow; writes: number; broken: boolean } = { now: { kind: "text", text: "" }, writes: 0, broken: false };
  const deps: AgentMoreDeps = {
    openUrl: (url, profileDir) => (opened.push({ url, profileDir }), true),
    openMailto: async (url) => (opened.push({ url, profileDir: null }), true),
    profiles: async () => [
      { dir: "Default", label: "Personal", aliases: ["personal", "me"] },
      { dir: "Profile 2", label: "Work", aliases: ["work"] },
    ],
    clipboard: {
      read: async () => clip.now,
      write: async (text) => {
        clip.writes += 1;
        if (!clip.broken) clip.now = { kind: "text", text };
      },
    },
    folders: () => ({ desktop: "C:\\Users\\t\\Desktop", documents: "C:\\Users\\t\\Documents", downloads: "C:\\Users\\t\\Downloads", pictures: "C:\\Users\\t\\Pictures", music: "C:\\Users\\t\\Music", videos: "C:\\Users\\t\\Videos" }),
    screens: () => [],
    now: () => new Date(2026, 0, 1),
    captureScreen: async () => null,
    helper: {
      move: async () => ({ ok: false, reason: "blocked" }),
      media: async () => ({ ok: true }),
      power: async () => ({ ok: true }),
      windows: async () => [],
      radio: async (_kind, on) => ({ ok: true, on }),
      mediaSession: async () => ({ done: true, now: null }),
    },
    cloudBrainAnswering: () => false,
    lookAt: async () => null,
    shutdown: async () => true,
    openSettings: async () => true,
    timers: new AgentTimers({ now: Date.now, after: () => () => {}, due: () => {} }),
    log,
    ...over,
  };
  return { run: agentMoreTools(deps), logged, opened, clip };
}

const ANSWER: BrainTurn = { call: { name: "answer", args: { text: "done" } } };

/** One call in a request that says `say`: whether it ran, or was an invalid call, and what the model was told. */
export async function tryCall(say: string, call: ToolCall): Promise<{ ran: number; invalid: number; told: string }> {
  const seen: AgentMessage[][] = [];
  let i = 0;
  const turns = [{ call }, ANSWER];
  const brain: ToolBrain = { next: async ({ messages }) => (seen.push(messages.map((m) => ({ ...m }))), turns[Math.min(i++, 1)]!) };
  const ran: ToolCall[] = [];
  const ports: AgentPorts = {
    brain,
    run: async (name, args) => (ran.push({ name, args: args as Record<string, unknown> }), { ok: true, text: "ok" }),
    confirm: async () => true,
    log: { info: () => {}, warn: () => {}, error: () => {} },
    now: () => 0,
  };
  const out = await runAgent({ say, context: "" }, ports);
  const told = seen[1]![3]!;
  return { ran: ran.length, invalid: out.invalid, told: told.role === "tool" ? told.content : "" };
}
