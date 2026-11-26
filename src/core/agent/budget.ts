// Keeps what the model is shown inside its context. Ollama does not fail when a conversation is too long: it silently
// drops the start of it, which is the system prompt with every rule. So each tool result is cut, and the oldest tool
// results are left out until the whole conversation fits; the system prompt and the request are never touched.
import type { AgentMessage } from "./loop";

/** A cautious count: English and JSON run about 3.5 to 4 characters a token, so 3 overestimates the tokens. */
export const CHARS_PER_TOKEN = 3;
/** One tool result as the agent sees it: about 700 tokens, so several fit beside the tool list. */
export const AGENT_RESULT_CHARS = 2000;
/** The whole conversation (system prompt, request, calls, results). With the tool list (about 2,400 tokens at 3 a
 * character), the reply (512) and the chat template, it fits 8,192 tokens: pinned by a test against the real list. */
export const AGENT_HISTORY_CHARS = 14_000;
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
    out[i] = { ...m, content: LEFT_OUT };
  }
  return out;
}
