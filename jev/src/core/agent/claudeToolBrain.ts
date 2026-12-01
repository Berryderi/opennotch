// The agent's ToolBrain on the Claude API (brief cloud-brain, 2026-11-25): an option Andrei turns on with his own
// key; the local model stays the default. The Messages API with the agent's own tools, one call a turn, and nothing
// else changed: the loop's checks, confirm gate and risk classes decide what runs, this file only picks the call.
//
// The conversation sent is append-only (each reply verbatim, thinking blocks included, then the result): Claude
// Haiku 5.5 and the newer models reject a thinking block whose earlier history changed, and the prompt cache only hits
// an unchanged prefix. So the loop's trimming of old results (budget.ts, there for Ollama's small context) is not
// passed on: what was sent once is sent the same way again.
//
// Privacy: what is sent is what the brief and the README name (the request, open window titles, what the tools read
// for it). The log gets token counts, cost and times; of an API error, its status, its type from a fixed list and, for
// a 400, its message's first plain words, cut before any quote (apiErrorFields). No other error text is kept.
import Anthropic from "@anthropic-ai/sdk";
import { BrainError, type BrainErrorCode } from "../control/brain";
import type { Logger } from "../log";
import { type CloudModelId, costUsd } from "./claudeModels";
import type { AgentMessage, BrainTurn, ToolBrain, ToolCall } from "./loop";
import type { ToolImage } from "./readTools";
import type { ToolSpec } from "./tools";

/** Room for a short think plus one call with a 500-character text, or a few sentences of answer. */
export const CLAUDE_MAX_TOKENS = 4096;
/** Voice: speed first. The model thinks less and makes fewer, more direct calls. */
const EFFORT = "low";
/** What the owner hears when the cloud model's safety check declines a request. */
export const CLAUDE_DECLINED = "The cloud model declined that.";

/** Why a cloud call failed, for the owner's note. Fixed codes only. */
export type CloudFailure = "auth" | "rate_limit" | "busy" | "http" | "connection" | "timeout" | "bad_reply";

const FAILURE_CODE: Record<CloudFailure, BrainErrorCode> = {
  auth: "http",
  rate_limit: "http",
  busy: "http",
  http: "http",
  connection: "unreachable",
  timeout: "timeout",
  bad_reply: "bad_reply",
};

export class CloudBrainError extends BrainError {
  constructor(
    readonly failure: CloudFailure,
    /** What the API said about a refused request, for the log (apiErrorFields). */
    readonly api: ApiErrorFields = {},
  ) {
    super(FAILURE_CODE[failure]);
    this.name = "CloudBrainError";
  }
}

/** An API error as the log keeps it: the HTTP status, the API's error type, and for a 400 the start of its message. */
export interface ApiErrorFields {
  status?: number;
  type?: string;
  detail?: string;
}

/** The API's error types (the SDK's ErrorType, plus the 413's): any other value is not logged. */
const API_ERROR_TYPES: ReadonlySet<string> = new Set([
  "invalid_request_error",
  "authentication_error",
  "billing_error",
  "permission_error",
  "not_found_error",
  "request_too_large",
  "rate_limit_error",
  "timeout_error",
  "api_error",
  "overloaded_error",
]);
/** A 400's message can quote what was sent (the request, what a tool read): only its plain start is kept. */
const PLAIN_START = /^[A-Za-z0-9 .,:;_()/=<>+-]*/;
const DETAIL_WORDS = 10;

function apiErrorFields(err: unknown): ApiErrorFields {
  if (!(err instanceof Anthropic.APIError) || typeof err.status !== "number") return {};
  const out: ApiErrorFields = { status: err.status };
  if (typeof err.type === "string" && API_ERROR_TYPES.has(err.type)) out.type = err.type;
  if (err.status === 400 && typeof err.apiMessage === "string") {
    // Cut at the first quote, bracket, newline or other character outside plain words, then keep a few words.
    const words = (PLAIN_START.exec(err.apiMessage)?.[0] ?? "").split(" ").filter((w) => w !== "");
    if (words.length > 0) out.detail = words.slice(0, DETAIL_WORDS).join(" ");
  }
  return out;
}

/** The one SDK call this brain makes; the app passes the real client's `messages`, tests a fake. */
export interface ClaudeMessagesPort {
  create(body: Anthropic.MessageCreateParamsNonStreaming, options: { timeout: number; maxRetries: number }): Promise<Anthropic.Message>;
}

export interface ClaudeToolBrainDeps {
  messages: ClaudeMessagesPort;
  model: CloudModelId;
  /** The loop's limit for a whole request: one call never waits longer. */
  timeoutMs: number;
  log: Logger;
  now(): number;
  /** Each response's cost in dollars (refusals and cut-off replies are billed too), for the day's spend. */
  spent(usd: number): void;
}

/** The SDK's real client, locked to Anthropic's own address, this key and the guarded fetch: nothing from the environment. */
export function claudeMessages(apiKey: string, fetch: typeof globalThis.fetch): ClaudeMessagesPort {
  const client = new Anthropic({
    apiKey,
    authToken: null,
    baseURL: CLAUDE_BASE_URL,
    // The net guard checks the first URL; refusing redirects keeps it the only one.
    fetch: (input, init) => fetch(input, { ...init, redirect: "error" }),
    maxRetries: 0,
    logLevel: "off",
    openTelemetry: false,
  });
  return { create: (body, options) => client.messages.create(body, options) };
}

export const CLAUDE_BASE_URL = "https://api.anthropic.com";

/** One request's conversation as sent, and the reply it ended on. */
interface Conversation {
  sent: Anthropic.MessageParam[];
  /** The call this brain returned last, by identity (the loop keeps the object), with the reply it came in. */
  last: { call: ToolCall; content: Anthropic.ContentBlock[] } | null;
}

export class ClaudeToolBrain implements ToolBrain {
  private convo: Conversation | null = null;

  constructor(private readonly deps: ClaudeToolBrainDeps) {}

  async next(req: { messages: readonly AgentMessage[]; tools: readonly ToolSpec[] }): Promise<BrainTurn> {
    const started = this.deps.now();
    try {
      const system = req.messages.find((m) => m.role === "system");
      const sent = this.conversation(req.messages);
      const body: Anthropic.MessageCreateParamsNonStreaming = {
        model: this.deps.model,
        max_tokens: CLAUDE_MAX_TOKENS,
        // Tools, then system, are the same for every request: one breakpoint caches both. The top-level one caches the
        // conversation so far, so each later turn of a request reads it back.
        system: [{ type: "text", text: system?.role === "system" ? system.content : "", cache_control: { type: "ephemeral" } }],
        tools: toClaudeTools(req.tools),
        tool_choice: { type: "auto", disable_parallel_tool_use: true },
        output_config: { effort: EFFORT },
        cache_control: { type: "ephemeral" },
        messages: sent,
      };
      let reply: Anthropic.Message;
      try {
        reply = await this.deps.messages.create(body, { timeout: this.deps.timeoutMs, maxRetries: 0 });
      } catch (err) {
        throw new CloudBrainError(failureOf(err), apiErrorFields(err));
      }
      this.deps.spent(costUsd(this.deps.model, reply.usage));
      logNumbers(this.deps.log, this.deps.now() - started, reply.usage);
      const turn = this.turnOf(reply, sent);
      return turn;
    } catch (err) {
      const failure: CloudFailure = err instanceof CloudBrainError ? err.failure : "bad_reply";
      const api = err instanceof CloudBrainError ? err.api : {};
      this.convo = null;
      this.deps.log.warn("brain_failed", { brain: "claude", code: failure, ms: this.deps.now() - started, ...api });
      throw err instanceof CloudBrainError ? err : new CloudBrainError(failure);
    }
  }

  /** The messages to send: this request's conversation so far plus the newest result, or a fresh start. */
  private conversation(messages: readonly AgentMessage[]): Anthropic.MessageParam[] {
    const user = messages.find((m) => m.role === "user");
    const userText = user?.role === "user" ? user.content : "";
    const lastAssistant = messages.findLastIndex((m) => m.role === "assistant");
    if (lastAssistant === -1) {
      // A new request: the loop starts each one with the system prompt and the request only.
      this.convo = { sent: [{ role: "user", content: userText }], last: null };
      return this.convo.sent;
    }
    const a = messages[lastAssistant]!;
    const result = messages[lastAssistant + 1];
    const convo = this.convo;
    if (a.role === "assistant" && result?.role === "tool" && convo?.last && convo.last.call === a.call) {
      const uses = convo.last.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
      const results: Anthropic.ToolResultBlockParam[] = uses.map((u, i) =>
        i === 0 ? { type: "tool_result", tool_use_id: u.id, content: resultContent(result.content, result.image), is_error: isError(result.content) } : { type: "tool_result", tool_use_id: u.id, content: "error: one tool call per reply: call it again on its own.", is_error: true },
      );
      convo.sent = [...convo.sent, { role: "assistant", content: convo.last.content }, { role: "user", content: results }];
      convo.last = null;
      return convo.sent;
    }
    // Not this brain's conversation (the request began on the local model, or a reply was lost): rebuilt from the
    // loop's history, without thinking blocks, so nothing in it is bound to an earlier version.
    this.convo = { sent: rebuild(messages, userText), last: null };
    return this.convo.sent;
  }

  private turnOf(reply: Anthropic.Message, sent: Anthropic.MessageParam[]): BrainTurn {
    if (reply.stop_reason === "refusal") {
      this.convo = null;
      return { text: CLAUDE_DECLINED };
    }
    if (reply.stop_reason === "max_tokens" || reply.stop_reason === "model_context_window_exceeded") throw new CloudBrainError("bad_reply");
    const use = reply.content.find((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
    if (use) {
      let args: unknown = use.input ?? {};
      if (typeof args === "string") {
        try {
          args = JSON.parse(args) as unknown;
        } catch {
          throw new CloudBrainError("bad_reply");
        }
      }
      // The loop checks the arguments against the tool's schema; a non-object is passed on so it is counted there.
      const call: ToolCall = { name: use.name, args: args as Record<string, unknown> };
      this.convo = { sent, last: { call, content: reply.content } };
      return { call };
    }
    const text = reply.content
      .filter((b): b is Anthropic.TextBlock => b.type === "text")
      .map((b) => b.text)
      .join("")
      .trim();
    if (text === "") throw new CloudBrainError("bad_reply");
    this.convo = null;
    return { text };
  }
}

const isError = (content: string): boolean => content.startsWith("error:");

/** A result's text, and look_at_screen's picture after it as an image block (sent once, then cached with the rest). */
function resultContent(text: string, image: ToolImage | undefined): Anthropic.ToolResultBlockParam["content"] {
  if (!image) return text;
  return [
    { type: "text", text },
    { type: "image", source: { type: "base64", media_type: image.mediaType, data: image.base64 } },
  ];
}

function rebuild(messages: readonly AgentMessage[], userText: string): Anthropic.MessageParam[] {
  const out: Anthropic.MessageParam[] = [{ role: "user", content: userText }];
  let n = 0;
  let pending: string | null = null;
  for (const m of messages) {
    if (m.role === "assistant") {
      n += 1;
      pending = `toolu_local_${n}`;
      out.push({ role: "assistant", content: [{ type: "tool_use", id: pending, name: m.call.name, input: m.call.args }] });
    } else if (m.role === "tool" && pending !== null) {
      out.push({ role: "user", content: [{ type: "tool_result", tool_use_id: pending, content: resultContent(m.content, m.image), is_error: isError(m.content) }] });
      pending = null;
    }
  }
  return out;
}

/** The keywords strict tool schemas reject (the API answers 400): the loop's checkArgs enforces them instead. */
const UNSUPPORTED = ["minLength", "maxLength", "minimum", "maximum", "multipleOf", "minItems", "maxItems"] as const;

/**
 * Strict tool use's limits per request (structured-outputs docs, "Schema complexity limits", read 2026-11-29): past
 * one, the API answers 400 before the model runs. The router's groups add up past 20 tools for most long phrases, and
 * all of them (40) are offered when it hears no group's words: 31 of 42 requests failed that way (2026-11-30 log).
 */
export const STRICT_LIMITS = { tools: 20, optionalParams: 24 } as const;

/**
 * A request's tools: strict when the whole set fits STRICT_LIMITS, otherwise all plain (same schemas, no `strict`).
 * Either way the loop's checkArgs validates every call against the full schema and the confirm gate is unchanged.
 */
export function toClaudeTools(specs: readonly ToolSpec[]): Anthropic.Tool[] {
  const optional = specs.reduce((n, s) => n + Object.keys(s.params.properties).filter((p) => !s.params.required.includes(p)).length, 0);
  const strict = specs.length <= STRICT_LIMITS.tools && optional <= STRICT_LIMITS.optionalParams;
  return specs.map((spec) => toClaudeTool(spec, strict));
}

/** One tool as the Messages API takes it: strict (by default), so its input always fits the schema; limits said in words. */
export function toClaudeTool(spec: ToolSpec, strict = true): Anthropic.Tool {
  const properties: Record<string, unknown> = {};
  for (const [name, raw] of Object.entries(spec.params.properties)) {
    const prop = { ...(raw as Record<string, unknown>) };
    const said: string[] = [];
    if (typeof prop.minimum === "number" && typeof prop.maximum === "number") said.push(`${prop.minimum} to ${prop.maximum}`);
    if (prop.minLength === 1) said.push("not empty");
    if (typeof prop.minItems === "number" && typeof prop.maxItems === "number") said.push(`${prop.minItems} to ${prop.maxItems} items`);
    for (const key of UNSUPPORTED) delete prop[key];
    // A list's items: the same keywords go (strict schemas reject them there too).
    if (prop.items && typeof prop.items === "object") {
      const items = { ...(prop.items as Record<string, unknown>) };
      for (const key of UNSUPPORTED) delete items[key];
      prop.items = items;
    }
    if (said.length > 0) prop.description = `${typeof prop.description === "string" ? prop.description : name} (${said.join(", ")})`;
    properties[name] = prop;
  }
  return {
    name: spec.name,
    description: spec.description,
    strict,
    input_schema: { type: "object", properties, required: [...spec.params.required], additionalProperties: false },
  };
}

function failureOf(err: unknown): CloudFailure {
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) return "auth";
  if (err instanceof Anthropic.RateLimitError) return "rate_limit";
  if (err instanceof Anthropic.InternalServerError) return "busy";
  if (err instanceof Anthropic.APIConnectionTimeoutError) return "timeout";
  if (err instanceof Anthropic.APIConnectionError) return "connection";
  if (err instanceof Anthropic.APIError && typeof err.status === "number") return "http";
  // A refusal by the net guard, or the network itself.
  return "connection";
}

function logNumbers(log: Logger, ms: number, usage: Anthropic.Usage): void {
  const n = (v: number | null | undefined): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  log.info("brain_ask", {
    brain: "claude",
    ms,
    inputTokens: n(usage.input_tokens),
    cacheWrite: n(usage.cache_creation_input_tokens),
    cacheRead: n(usage.cache_read_input_tokens),
    outputTokens: n(usage.output_tokens),
  });
}
