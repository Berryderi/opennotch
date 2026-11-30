// The agent's ToolBrain on the local Ollama, with Ollama's native tool calling. Same rules as the planner's brain
// (src/core/control/brain.ts): loopback only, the installed model checked to be local before the first question, no
// redirects, a deadline per request, no thinking, temperature 0, and numbers only in the log.
import type { Logger } from "../log";
import { BrainError, KEEP_ALIVE, OllamaBrain, type OllamaBrainDeps, ollamaRequest } from "../control/brain";
import type { AgentMessage, BrainTurn, ToolBrain } from "./loop";
import type { ToolSpec } from "./tools";

/** The tool list alone is about 2,000 tokens and a request can carry 12 calls and results: 4,096 is too small, and
 * Ollama would silently drop the start of the conversation (the system prompt) instead of failing. */
export const AGENT_CONTEXT_TOKENS = 8192;
/** Enough for one call with a 500-character text, or a few sentences of answer. */
export const MAX_REPLY_TOKENS = 512;

/** "Answer: Sent hi." or ".answer\n...": the model writing the tool's name instead of calling it. */
const ANSWER_LABEL = /^\.?answer\s*(:|\n)\s*/i;

export class OllamaToolBrain implements ToolBrain {
  private readonly base: OllamaBrain;
  private verified = false;

  constructor(private readonly deps: OllamaBrainDeps) {
    this.base = new OllamaBrain(deps);
  }

  status(): ReturnType<OllamaBrain["status"]> {
    return this.base.status();
  }

  async next(req: { messages: readonly AgentMessage[]; tools: readonly ToolSpec[] }): Promise<BrainTurn> {
    const started = this.deps.now();
    try {
      await this.ensureLocalModel();
      const ask = (think: boolean, note?: string): Promise<unknown> =>
        ollamaRequest(this.deps, "POST", "chat", {
          model: this.deps.model,
          messages: [...req.messages.map(toOllama), ...(note !== undefined ? [{ role: "user", content: note }] : [])],
          tools: req.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.params } })),
          stream: false,
          think,
          options: { temperature: 0, num_ctx: AGENT_CONTEXT_TOKENS, num_predict: MAX_REPLY_TOKENS },
          keep_alive: KEEP_ALIVE,
        });
      let reply = await ask(false);
      if (droppedCall(reply)) {
        // Ollama drops a call to a tool it was not given, and the router offers only a few (eval 2026-11-29: three
        // tasks' first call was focus_window, not offered). Naming the offered tools is a one-second fix; thinking
        // spent all its reply tokens on those tasks.
        this.deps.log.info("brain_retry_tools", {});
        reply = await ask(false, `That reply did not call one of your tools. Call exactly one of: ${req.tools.map((t) => t.name).join(", ")}.`);
      }
      if (droppedCall(reply)) {
        // Ollama 0.40.16 with think:false sometimes drops a well-formed qwen3 tool call and returns an empty message
        // (seen 2026-11-12: the raw text was a valid <tool_call>). With thinking on it parses; slower, so only then.
        this.deps.log.info("brain_retry_thinking", {});
        reply = await ask(true);
      }
      const turn = parseTurn(reply);
      logNumbers(this.deps.log, this.deps.now() - started, reply);
      return turn;
    } catch (err) {
      const code = err instanceof BrainError ? err.code : "unreachable";
      this.deps.log.warn("brain_failed", { code, ms: this.deps.now() - started });
      throw err instanceof BrainError ? err : new BrainError(code);
    }
  }

  private async ensureLocalModel(): Promise<void> {
    if (this.verified) return;
    const status = await this.base.status();
    if (!status.ok) throw new BrainError(status.reason === "off" ? "unreachable" : status.reason);
    this.verified = true;
  }
}

function toOllama(m: AgentMessage): Record<string, unknown> {
  if (m.role === "assistant") return { role: "assistant", content: "", tool_calls: [{ function: { name: m.call.name, arguments: m.call.args } }] };
  if (m.role === "tool") return { role: "tool", content: m.content, tool_name: m.name };
  return { role: m.role, content: m.content };
}

/** No text and no call, although the model produced tokens: what a dropped tool call looks like from outside. */
function droppedCall(reply: unknown): boolean {
  const r = reply as { message?: { content?: unknown; tool_calls?: unknown }; eval_count?: unknown } | null;
  const empty = typeof r?.message?.content !== "string" || r.message.content.trim() === "";
  const noCalls = !Array.isArray(r?.message?.tool_calls) || r.message.tool_calls.length === 0;
  return empty && noCalls && typeof r?.eval_count === "number" && r.eval_count > 0;
}

function parseTurn(reply: unknown): BrainTurn {
  const message = (reply as { message?: { content?: unknown; tool_calls?: unknown } } | null)?.message;
  if (typeof message !== "object" || message === null) throw new BrainError("bad_reply");
  const calls = message.tool_calls;
  if (Array.isArray(calls) && calls.length > 0) {
    const fn = (calls[0] as { function?: { name?: unknown; arguments?: unknown } } | null)?.function;
    if (typeof fn?.name !== "string" || fn.name === "") throw new BrainError("bad_reply");
    let args: unknown = fn.arguments ?? {};
    if (typeof args === "string") {
      try {
        args = JSON.parse(args) as unknown;
      } catch {
        throw new BrainError("bad_reply");
      }
    }
    // The loop checks the arguments against the tool's schema; a non-object here is passed on so it is counted there.
    return { call: { name: fn.name, args: args as Record<string, unknown> } };
  }
  const text = typeof message.content === "string" ? message.content.replace(/<think>[\s\S]*?<\/think>/g, "").trim().replace(ANSWER_LABEL, "") : "";
  if (text === "") throw new BrainError("bad_reply");
  return { text };
}

function logNumbers(log: Logger, ms: number, reply: unknown): void {
  const count = (key: string): number => {
    const n = (reply as Record<string, unknown> | null)?.[key];
    return typeof n === "number" && Number.isFinite(n) ? n : 0;
  };
  log.info("brain_ask", { ms, promptTokens: count("prompt_eval_count"), outputTokens: count("eval_count") });
}
