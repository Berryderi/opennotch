import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { LEFT_OUT } from "../src/core/agent/budget";
import { CLAUDE_DECLINED, CloudBrainError, ClaudeToolBrain, type ClaudeMessagesPort, toClaudeTool } from "../src/core/agent/claudeToolBrain";
import { AGENT_SYSTEM, type AgentMessage, runAgent, userMessage } from "../src/core/agent/loop";
import { TOOLS } from "../src/core/agent/tools";
import { BrainError } from "../src/core/control/brain";
import type { Logger } from "../src/core/log";

type Body = Anthropic.MessageCreateParamsNonStreaming;
type Reply = { content: unknown[]; stop_reason: Anthropic.StopReason; usage?: Partial<Anthropic.Usage> };

const SYSTEM: AgentMessage = { role: "system", content: AGENT_SYSTEM };
const USER: AgentMessage = { role: "user", content: userMessage("how much disk space is free", "Screens: 1") };
const thinking = { type: "thinking", thinking: "", signature: "sig-1" };
const toolUse = (id: string, name: string, input: unknown) => ({ type: "tool_use", id, name, input, caller: { type: "direct" } });
const text = (t: string) => ({ type: "text", text: t, citations: null });

/**
 * A fake Messages API with a prompt cache that behaves like the real one: a request reads from the cache only when its
 * tools and system are byte-identical to an earlier request's and that request's messages are an exact prefix of its own.
 */
function rig(replies: (Reply | Error)[]) {
  const bodies: Body[] = [];
  const options: { timeout: number; maxRetries: number }[] = [];
  const logs: { event: string; data: Record<string, unknown> }[] = [];
  const log: Logger = {
    info: (event, data) => logs.push({ event, data: data ?? {} }),
    warn: (event, data) => logs.push({ event, data: data ?? {} }),
    error: (event, data) => logs.push({ event, data: data ?? {} }),
  };
  const spent: number[] = [];
  const messages: ClaudeMessagesPort = {
    create: async (body, opts) => {
      const copy = JSON.parse(JSON.stringify(body)) as Body;
      const earlier = bodies.find((b) => JSON.stringify([b.tools, b.system]) === JSON.stringify([copy.tools, copy.system]) && JSON.stringify(copy.messages.slice(0, b.messages.length)) === JSON.stringify(b.messages));
      bodies.push(copy);
      options.push(opts);
      const next = replies.shift();
      if (!next) throw new Error("no reply scripted");
      if (next instanceof Error) throw next;
      const usage = { input_tokens: 300, output_tokens: 40, cache_creation_input_tokens: earlier ? 200 : 2400, cache_read_input_tokens: earlier ? 2400 : 0, ...next.usage };
      return { id: "msg", type: "message", role: "assistant", model: "claude-haiku-5-5", content: next.content, stop_reason: next.stop_reason, stop_sequence: null, usage } as unknown as Anthropic.Message;
    },
  };
  let t = 0;
  const brain = new ClaudeToolBrain({ messages, model: "claude-haiku-5-5", timeoutMs: 30_000, log, now: () => (t += 10), spent: (usd) => spent.push(usd) });
  return { brain, bodies, options, logs, spent };
}

describe("ClaudeToolBrain", () => {
  it("asks with the stable prefix cached, one call at most, low effort, no sampling settings and no retries", async () => {
    const { brain, bodies, options } = rig([{ content: [thinking, toolUse("toolu_1", "system_info", { topic: "disk" })], stop_reason: "tool_use" }]);
    const turn = await brain.next({ messages: [SYSTEM, USER], tools: TOOLS });
    expect(turn).toEqual({ call: { name: "system_info", args: { topic: "disk" } } });
    const body = bodies[0]!;
    expect(body.model).toBe("claude-haiku-5-5");
    expect(body.system).toEqual([{ type: "text", text: AGENT_SYSTEM, cache_control: { type: "ephemeral" } }]);
    expect(body.cache_control).toEqual({ type: "ephemeral" });
    expect(body.tool_choice).toEqual({ type: "auto", disable_parallel_tool_use: true });
    expect(body.output_config).toEqual({ effort: "low" });
    expect(body).not.toHaveProperty("thinking");
    expect(body).not.toHaveProperty("temperature");
    expect(body.messages).toEqual([{ role: "user", content: USER.content }]);
    expect(body.tools).toHaveLength(TOOLS.length);
    expect(options[0]).toEqual({ timeout: 30_000, maxRetries: 0 });
  });

  it("sends strict tools with only the schema keywords strict mode accepts, the ranges moved into the words", () => {
    for (const spec of TOOLS) {
      const tool = toClaudeTool(spec);
      expect(tool.strict).toBe(true);
      const schema = JSON.stringify(tool.input_schema);
      expect(schema).not.toMatch(/"(minLength|maxLength|minimum|maximum|multipleOf)"/);
      expect(tool.input_schema.additionalProperties).toBe(false);
      expect(tool.input_schema.required).toEqual(spec.params.required);
    }
    const open = toClaudeTool(TOOLS.find((t) => t.name === "open")!);
    expect((open.input_schema.properties as Record<string, { description: string }>).screen!.description).toBe("screen number (1 to 9)");
    const focus = toClaudeTool(TOOLS.find((t) => t.name === "focus_window")!);
    expect((focus.input_schema.properties as Record<string, { description: string }>).window!.description).toBe("app name or title words (not empty)");
    // The loop's own tool list keeps its limits: checkArgs still enforces them on every call.
    expect(JSON.stringify(TOOLS)).toMatch(/"minLength"/);
  });

  it("keeps the conversation append-only: its own reply verbatim (thinking included), then the result with its id", async () => {
    const first = [thinking, text("Checking."), toolUse("toolu_1", "system_info", { topic: "disk" })];
    const { brain, bodies, logs } = rig([
      { content: first, stop_reason: "tool_use" },
      { content: [{ ...thinking, signature: "sig-2" }, toolUse("toolu_2", "answer", { text: "40 GB free" })], stop_reason: "tool_use" },
    ]);
    const t1 = await brain.next({ messages: [SYSTEM, USER], tools: TOOLS });
    if (!("call" in t1)) throw new Error("expected a call");
    const history: AgentMessage[] = [SYSTEM, USER, { role: "assistant", call: t1.call }, { role: "tool", name: "system_info", content: "Disk C: 40 GB free" }];
    const t2 = await brain.next({ messages: history, tools: TOOLS });
    expect(t2).toEqual({ call: { name: "answer", args: { text: "40 GB free" } } });
    const [b1, b2] = [bodies[0]!, bodies[1]!];
    expect(b2.system).toEqual(b1.system);
    expect(b2.tools).toEqual(b1.tools);
    expect(b2.messages.slice(0, b1.messages.length)).toEqual(b1.messages);
    expect(b2.messages.slice(1)).toEqual([
      { role: "assistant", content: first },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "Disk C: 40 GB free", is_error: false }] },
    ]);
    const asks = logs.filter((l) => l.event === "brain_ask");
    expect(asks[0]!.data.cacheRead).toBe(0);
    expect(asks[1]!.data.cacheRead).toBeGreaterThan(0);
  });

  it("keeps a result the loop later left out to save room as it was first sent: the history never changes", async () => {
    const { brain, bodies } = rig([
      { content: [toolUse("toolu_1", "list_windows", {})], stop_reason: "tool_use" },
      { content: [toolUse("toolu_2", "system_info", { topic: "disk" })], stop_reason: "tool_use" },
      { content: [text("done")], stop_reason: "end_turn" },
    ]);
    const t1 = await brain.next({ messages: [SYSTEM, USER], tools: TOOLS });
    if (!("call" in t1)) throw new Error("expected a call");
    const a1: AgentMessage = { role: "assistant", call: t1.call };
    const t2 = await brain.next({ messages: [SYSTEM, USER, a1, { role: "tool", name: "list_windows", content: "Notepad" }], tools: TOOLS });
    if (!("call" in t2)) throw new Error("expected a call");
    // fitHistory copies each message and swaps an old result's text; the call objects stay the same.
    const trimmed: AgentMessage[] = [SYSTEM, USER, { ...a1 }, { role: "tool", name: "list_windows", content: LEFT_OUT }, { role: "assistant", call: t2.call }, { role: "tool", name: "system_info", content: "40 GB" }];
    await brain.next({ messages: trimmed, tools: TOOLS });
    expect(JSON.stringify(bodies[2]!.messages)).toContain("Notepad");
    expect(JSON.stringify(bodies[2]!.messages)).not.toContain(LEFT_OUT);
    expect(bodies[2]!.messages.slice(0, bodies[1]!.messages.length)).toEqual(bodies[1]!.messages);
  });

  it("marks a failed tool's result as an error", async () => {
    const { brain, bodies } = rig([
      { content: [toolUse("toolu_1", "read_file", { path: "C:\\x.txt" })], stop_reason: "tool_use" },
      { content: [text("I couldn't read it.")], stop_reason: "end_turn" },
    ]);
    const t1 = await brain.next({ messages: [SYSTEM, USER], tools: TOOLS });
    if (!("call" in t1)) throw new Error("expected a call");
    await brain.next({ messages: [SYSTEM, USER, { role: "assistant", call: t1.call }, { role: "tool", name: "read_file", content: "error: no such file" }], tools: TOOLS });
    expect(bodies[1]!.messages[2]).toEqual({ role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "error: no such file", is_error: true }] });
  });

  it("answers every extra call in a reply, so no call is left without a result", async () => {
    const { brain, bodies } = rig([
      { content: [toolUse("toolu_1", "list_windows", {}), toolUse("toolu_x", "system_info", { topic: "cpu" })], stop_reason: "tool_use" },
      { content: [text("ok")], stop_reason: "end_turn" },
    ]);
    const t1 = await brain.next({ messages: [SYSTEM, USER], tools: TOOLS });
    expect(t1).toEqual({ call: { name: "list_windows", args: {} } });
    if (!("call" in t1)) throw new Error("expected a call");
    await brain.next({ messages: [SYSTEM, USER, { role: "assistant", call: t1.call }, { role: "tool", name: "list_windows", content: "Notepad" }], tools: TOOLS });
    const results = bodies[1]!.messages[2]!.content as { tool_use_id: string; is_error: boolean }[];
    expect(results.map((r) => [r.tool_use_id, r.is_error])).toEqual([
      ["toolu_1", false],
      ["toolu_x", true],
    ]);
  });

  it("rebuilds the conversation without thinking when the history is not its own (the request began on another brain)", async () => {
    const { brain, bodies } = rig([{ content: [text("fine")], stop_reason: "end_turn" }]);
    const history: AgentMessage[] = [SYSTEM, USER, { role: "assistant", call: { name: "list_windows", args: {} } }, { role: "tool", name: "list_windows", content: "Notepad" }];
    expect(await brain.next({ messages: history, tools: TOOLS })).toEqual({ text: "fine" });
    const sent = bodies[0]!.messages;
    expect(sent).toHaveLength(3);
    const use = (sent[1]!.content as { type: string; id: string }[])[0]!;
    expect(use.type).toBe("tool_use");
    expect(JSON.stringify(sent)).not.toContain("thinking");
    expect((sent[2]!.content as { tool_use_id: string }[])[0]!.tool_use_id).toBe(use.id);
  });

  it("starts a new conversation for each request", async () => {
    const { brain, bodies } = rig([
      { content: [toolUse("toolu_1", "list_windows", {})], stop_reason: "tool_use" },
      { content: [text("hi")], stop_reason: "end_turn" },
    ]);
    await brain.next({ messages: [SYSTEM, USER], tools: TOOLS });
    const other: AgentMessage = { role: "user", content: userMessage("what time is it", "Screens: 1") };
    await brain.next({ messages: [SYSTEM, other], tools: TOOLS });
    expect(bodies[1]!.messages).toEqual([{ role: "user", content: other.content }]);
  });

  it("takes plain text as the answer and parses a call's input given as JSON text", async () => {
    const { brain } = rig([
      { content: [thinking, text("  It is 9 pm. ")], stop_reason: "end_turn" },
      { content: [toolUse("toolu_1", "open", '{"what":"notepad"}')], stop_reason: "tool_use" },
    ]);
    expect(await brain.next({ messages: [SYSTEM, USER], tools: TOOLS })).toEqual({ text: "It is 9 pm." });
    expect(await brain.next({ messages: [SYSTEM, USER], tools: TOOLS })).toEqual({ call: { name: "open", args: { what: "notepad" } } });
  });

  it("refuses an empty reply, a reply cut off at max_tokens and unparsable input, but still counts their cost", async () => {
    const { brain, spent } = rig([
      { content: [thinking], stop_reason: "end_turn" },
      { content: [thinking, toolUse("toolu_1", "open", { what: "no" })], stop_reason: "max_tokens" },
      { content: [toolUse("toolu_1", "open", "{not json")], stop_reason: "tool_use" },
      { content: [text("partial")], stop_reason: "model_context_window_exceeded" },
    ]);
    for (let i = 0; i < 4; i += 1) {
      const err = await brain.next({ messages: [SYSTEM, USER], tools: TOOLS }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(CloudBrainError);
      expect((err as CloudBrainError).code).toBe("bad_reply");
      expect((err as CloudBrainError).failure).toBe("bad_reply");
    }
    expect(spent).toHaveLength(4);
  });

  it("answers a refusal with a fixed sentence, and the refusal's cost counts", async () => {
    const { brain, spent } = rig([{ content: [], stop_reason: "refusal", usage: { input_tokens: 1000, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } }]);
    expect(await brain.next({ messages: [SYSTEM, USER], tools: TOOLS })).toEqual({ text: CLAUDE_DECLINED });
    expect(CLAUDE_DECLINED).toBe("The cloud model declined that.");
    expect(spent[0]).toBeCloseTo((1000 * 0.1) / 1e6, 12);
  });

  it("reports each response's cost from its usage", async () => {
    const { brain, spent } = rig([{ content: [text("hi")], stop_reason: "end_turn", usage: { input_tokens: 1000, output_tokens: 100, cache_creation_input_tokens: 2000, cache_read_input_tokens: 0 } }]);
    await brain.next({ messages: [SYSTEM, USER], tools: TOOLS });
    expect(spent[0]).toBeCloseTo((1000 * 0.1 + 2000 * 0.125 + 100 * 0.5) / 1e6, 12);
  });

  it("turns the SDK's typed errors into fixed codes, never retrying", async () => {
    const headers = new Headers();
    const cases: [Error, string, string][] = [
      [new Anthropic.AuthenticationError(401, undefined, "bad key", headers), "auth", "http"],
      [new Anthropic.PermissionDeniedError(403, undefined, "no", headers), "auth", "http"],
      [new Anthropic.RateLimitError(429, undefined, "slow down", headers), "rate_limit", "http"],
      [new Anthropic.InternalServerError(529, undefined, "overloaded", headers), "busy", "http"],
      [new Anthropic.BadRequestError(400, undefined, "bad", headers), "http", "http"],
      [new Anthropic.APIConnectionTimeoutError(), "timeout", "timeout"],
      [new Anthropic.APIConnectionError({ message: "offline" }), "connection", "unreachable"],
      [new Error("network request blocked: api.anthropic.com"), "connection", "unreachable"],
    ];
    const { brain, bodies, logs } = rig(cases.map(([e]) => e));
    for (const [, failure, code] of cases) {
      const err = await brain.next({ messages: [SYSTEM, USER], tools: TOOLS }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(BrainError);
      expect((err as CloudBrainError).failure).toBe(failure);
      expect((err as CloudBrainError).code).toBe(code);
      expect((err as Error).message).not.toMatch(/bad key|slow down|offline|blocked/);
    }
    expect(bodies).toHaveLength(cases.length);
    expect(JSON.stringify(logs)).not.toMatch(/bad key|slow down|offline|blocked/);
  });

  it("logs an API error's status and type, and for a 400 the start of its message, cut before anything it quotes", async () => {
    const headers = new Headers();
    const body = (type: string, message: string) => ({ type: "error", error: { type, message } });
    const { brain, logs } = rig([
      new Anthropic.BadRequestError(400, body("invalid_request_error", "tools: Too many strict tools (39). The maximum is 20. Try fewer tools."), undefined, headers),
      new Anthropic.BadRequestError(400, body("invalid_request_error", 'messages.0.content: unexpected "delete my secret essay" here'), undefined, headers),
      new Anthropic.BadRequestError(400, body("invalid_request_error", "Schema is too complex for compilation."), undefined, headers),
      new Anthropic.RateLimitError(429, body("rate_limit_error", "Number of request tokens has exceeded your secret limit"), undefined, headers),
      new Anthropic.BadRequestError(400, body("made_up_type_with secret words", "x"), undefined, headers),
      new Anthropic.APIConnectionError({ message: "offline" }),
    ]);
    for (let i = 0; i < 6; i += 1) await brain.next({ messages: [SYSTEM, USER], tools: TOOLS }).catch(() => {});
    const failed = logs.filter((l) => l.event === "brain_failed").map((l) => l.data);
    expect(failed[0]).toMatchObject({ brain: "claude", code: "http", status: 400, type: "invalid_request_error", detail: "tools: Too many strict tools (39). The maximum is 20." });
    expect(failed[1]).toMatchObject({ status: 400, type: "invalid_request_error", detail: "messages.0.content: unexpected" });
    expect(failed[2]).toMatchObject({ status: 400, detail: "Schema is too complex for compilation." });
    expect(failed[3]).toMatchObject({ code: "rate_limit", status: 429, type: "rate_limit_error" });
    expect(failed[3]).not.toHaveProperty("detail");
    expect(failed[4]).toMatchObject({ status: 400 });
    expect(failed[4]).not.toHaveProperty("type");
    expect(failed[5]).toMatchObject({ code: "connection" });
    expect(failed[5]).not.toHaveProperty("status");
    expect(JSON.stringify(logs)).not.toMatch(/secret|offline/);
  });

  it("logs numbers only: nothing said, read or answered", async () => {
    const { brain, logs } = rig([{ content: [text("Your secret plan is in notes.txt")], stop_reason: "end_turn" }]);
    await brain.next({ messages: [SYSTEM, USER], tools: TOOLS });
    const logged = JSON.stringify(logs);
    expect(logged).not.toContain("secret");
    expect(logged).not.toContain("disk space");
    for (const l of logs) for (const v of Object.values(l.data)) expect(typeof v === "number" || typeof v === "string").toBe(true);
    expect(logs.find((l) => l.event === "brain_ask")!.data).toMatchObject({ brain: "claude", inputTokens: 300, outputTokens: 40 });
  });

  it("only chooses the call: the loop's checks still refuse a bad one", async () => {
    const { brain } = rig([
      { content: [toolUse("toolu_1", "focus_window", { window: "" })], stop_reason: "tool_use" },
      { content: [toolUse("toolu_2", "answer", { text: "Could not." })], stop_reason: "tool_use" },
    ]);
    const ran: string[] = [];
    const result = await runAgent(
      { say: "switch to notepad", context: "Screens: 1" },
      { brain, run: async (name) => (ran.push(name), { ok: true, text: "ok" }), confirm: async () => false, log: { info() {}, warn() {}, error() {} }, now: () => 0 },
    );
    expect(result.outcome).toBe("answered");
    expect(result.invalid).toBe(1);
    expect(ran).toEqual([]);
  });
});
