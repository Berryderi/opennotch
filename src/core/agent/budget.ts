// Keeps what the model is shown inside its context. Ollama does not fail when a conversation is too long: it silently
// drops the start of it, which is the system prompt with every rule. So each tool result is cut, and the oldest tool
// results are left out until the whole conversation fits; the system prompt and the request are never touched.
import type { AgentMessage } from "./loop";
import { AGENT_CONTEXT_TOKENS, MAX_REPLY_TOKENS } from "./ollamaToolBrain";
import { CLOUD_ONLY_TOOLS, type ToolSpec } from "./tools";

/** A cautious count: English and JSON run about 3.5 to 4 characters a token, so 3 overestimates the tokens. */
export const CHARS_PER_TOKEN = 3;
/** One tool result as the agent sees it: about 700 tokens, so several fit beside the tool list. */
export const AGENT_RESULT_CHARS = 2000;
/** The whole conversation (system prompt, request, calls, results) at most. Beside the tools offered, the reply (512)
 * and the chat template it must fit 8,192 tokens, so with many tools offered it gets less (historyBudget). */
export const AGENT_HISTORY_CHARS = 14_000;
/**
 * The least the history gets beside every tool: the system prompt (about 1,600), the request with the PC's windows (up
 * to about 2,500) and two results (2,000 each). A test pins the whole tool list to leave at least this.
 */
export const MIN_HISTORY_CHARS = 8100;
/** Role markers and the tool-list wrapper the chat template adds around everything. */
export const TEMPLATE_TOKENS = 300;
/** All the context there is for the tools and the history: the model's, less the reply and the template. */
const ROOM_CHARS = (AGENT_CONTEXT_TOKENS - MAX_REPLY_TOKENS - TEMPLATE_TOKENS) * CHARS_PER_TOKEN;
/** What an old result is replaced with when the conversation would not fit. */
export const LEFT_OUT = "(an older result, left out to save room)";

/** Role markers and the like that every message adds in the chat template. */
const PER_MESSAGE = 20;

function chars(m: AgentMessage): number {
  if (m.role === "assistant") return JSON.stringify(m.call).length + PER_MESSAGE;
  return m.content.length + (m.role === "tool" ? m.name.length : 0) + PER_MESSAGE;
}

export function historyChars(messages: readonly AgentMessage[]): number {
  return messages.reduce((n, m) => n + chars(m), 0);
}

/** A copy of the conversation that fits `budget`, oldest tool results left out first. */
export function fitHistory(messages: readonly AgentMessage[], budget: number): AgentMessage[] {
  const out = messages.map((m) => ({ ...m }));
  let total = historyChars(out);
  for (let i = 0; i < out.length && total > budget; i += 1) {
    const m = out[i]!;
    if (m.role !== "tool" || m.content.length <= LEFT_OUT.length) continue;
    total -= m.content.length - LEFT_OUT.length;
    // A picture goes with its text: a left-out result shows nothing of what it was.
    out[i] = { role: "tool", name: m.name, content: LEFT_OUT };
  }
  return out;
}

/** The tool list's length as the brain sends it (ollamaToolBrain's "tools"). */
export function toolListChars(tools: readonly ToolSpec[]): number {
  return JSON.stringify(tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.params } }))).length;
}

/**
 * The history's budget beside these tools (more-tools, 2026-11-25): what the context has left after them, at most
 * AGENT_HISTORY_CHARS. The router usually offers a few groups, so most requests keep the whole budget; offering every
 * tool takes room from the oldest results instead of letting Ollama drop the system prompt.
 */
export function historyBudget(tools: readonly ToolSpec[]): number {
  // The local model is never shown a cloud-only tool (SwitchingBrain), and the cloud brain keeps its own history.
  const local = tools.filter((t) => !CLOUD_ONLY_TOOLS.includes(t.name));
  // One token less: the tool list and the history are each counted rounded up.
  return Math.min(AGENT_HISTORY_CHARS, ROOM_CHARS - toolListChars(local) - CHARS_PER_TOKEN);
}
