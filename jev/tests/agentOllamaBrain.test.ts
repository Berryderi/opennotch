import { describe, expect, it } from "vitest";
import type { AgentMessage } from "../src/core/agent/loop";
import { AGENT_CONTEXT_TOKENS, OllamaToolBrain } from "../src/core/agent/ollamaToolBrain";
import { TOOLS } from "../src/core/agent/tools";
import { BrainError } from "../src/core/control/brain";
import type { Logger } from "../src/core/log";

interface Seen {
  url: string;
  body: Record<string, unknown> | null;
  redirect: RequestRedirect | undefined;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const TAGS_OK = { models: [{ name: "qwen3:8b", model: "qwen3:8b" }] };
const reply = (message: Record<string, unknown>) => ({ model: "qwen3:8b", message: { role: "assistant", content: "", ...message }, done: true, prompt_eval_count: 900, eval_count: 20 });

function rig(chat: unknown, opts: { model?: string; tags?: unknown } = {}) {
  const seen: Seen[] = [];
  const logs: { event: string; data: Record<string, unknown> }[] = [];
  const log: Logger = {
    info: (event, data) => logs.push({ event, data: data ?? {} }),
    warn: (event, data) => logs.push({ event, data: data ?? {} }),
    error: (event, data) => logs.push({ event, data: data ?? {} }),
  };
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    seen.push({ url, body: typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null, redirect: init?.redirect });
    if (url.endsWith("/api/tags")) return json(opts.tags ?? TAGS_OK);
    if (url.endsWith("/api/chat")) return json(chat);
    return json({}, 404);
  }) as typeof fetch;
  let t = 0;
  const brain = new OllamaToolBrain({ port: 11434, model: opts.model ?? "qwen3:8b", fetch: fakeFetch, timeoutMs: 5000, log, now: () => (t += 5) });
  return { brain, seen, logs };
}

const MESSAGES: AgentMessage[] = [
  { role: "system", content: "sys" },
  { role: "user", content: "Request: dark mode" },
  { role: "assistant", call: { name: "system_info", args: { topic: "time" } } },
  { role: "tool", name: "system_info", content: "19:10" },
];

describe("OllamaToolBrain", () => {
  it("asks loopback Ollama with the tools, no thinking, temperature 0 and no redirects", async () => {
    const { brain, seen } = rig(reply({ tool_calls: [{ function: { name: "set_theme", arguments: { mode: "dark" } } }] }));
    await brain.next({ messages: MESSAGES, tools: TOOLS });
    for (const s of seen) {
      expect(s.url.startsWith("http://127.0.0.1:11434/api/")).toBe(true);
      expect(s.redirect).toBe("error");
    }
    const body = seen.find((s) => s.url.endsWith("/api/chat"))!.body!;
    expect(body.think).toBe(false);
    expect(body.stream).toBe(false);
    expect(body.options).toMatchObject({ temperature: 0, num_ctx: AGENT_CONTEXT_TOKENS });
    const tools = body.tools as { type: string; function: { name: string; parameters: unknown } }[];
    expect(tools.map((t) => t.function.name)).toEqual(TOOLS.map((t) => t.name));
    expect(tools[0]).toEqual({ type: "function", function: { name: TOOLS[0]!.name, description: TOOLS[0]!.description, parameters: TOOLS[0]!.params } });
  });

  it("sends earlier calls and results in Ollama's shape", async () => {
    const { brain, seen } = rig(reply({ tool_calls: [{ function: { name: "answer", arguments: { text: "hi" } } }] }));
    await brain.next({ messages: MESSAGES, tools: TOOLS });
    const body = seen.find((s) => s.url.endsWith("/api/chat"))!.body!;
    expect(body.messages).toEqual([
      { role: "system", content: "sys" },
      { role: "user", content: "Request: dark mode" },
      { role: "assistant", content: "", tool_calls: [{ function: { name: "system_info", arguments: { topic: "time" } } }] },
      { role: "tool", content: "19:10", tool_name: "system_info" },
    ]);
  });

  it("returns the first tool call", async () => {
    const { brain } = rig(reply({ tool_calls: [{ function: { name: "set_theme", arguments: { mode: "dark" } } }, { function: { name: "answer", arguments: { text: "x" } } }] }));
    expect(await brain.next({ messages: MESSAGES, tools: TOOLS })).toEqual({ call: { name: "set_theme", args: { mode: "dark" } } });
  });

  it("reads arguments sent as a JSON string", async () => {
    const { brain } = rig(reply({ tool_calls: [{ function: { name: "open", arguments: '{"what":"chrome"}' } }] }));
    expect(await brain.next({ messages: MESSAGES, tools: TOOLS })).toEqual({ call: { name: "open", args: { what: "chrome" } } });
  });

  it("returns plain text as text, without any thinking block", async () => {
    const { brain } = rig(reply({ content: "<think>hm</think>\n It is 7 pm. " }));
    expect(await brain.next({ messages: MESSAGES, tools: TOOLS })).toEqual({ text: "It is 7 pm." });
  });

  it("rejects an empty reply or a call without a name", async () => {
    for (const bad of [reply({ content: "  " }), reply({ tool_calls: [{ function: { arguments: {} } }] }), reply({ tool_calls: [{ function: { name: "open", arguments: "{oops" } }] }), { nothing: true }]) {
      const { brain } = rig(bad);
      await expect(brain.next({ messages: MESSAGES, tools: TOOLS })).rejects.toEqual(new BrainError("bad_reply"));
    }
  });

  /** A brain whose Ollama answers each chat request in turn from `replies` (the last one repeats). */
  function sequenced(replies: ((body: Record<string, unknown>) => unknown)[]) {
    const chats: Record<string, unknown>[] = [];
    const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith("/api/tags")) return json(TAGS_OK);
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      chats.push(body);
      return json(replies[Math.min(chats.length, replies.length) - 1]!(body));
    }) as typeof fetch;
    const logs: string[] = [];
    const log: Logger = { info: (e) => logs.push(e), warn: (e) => logs.push(e), error: (e) => logs.push(e) };
    const brain = new OllamaToolBrain({ port: 11434, model: "qwen3:8b", fetch: fakeFetch, timeoutMs: 5000, log, now: () => 0 });
    return { brain, chats, logs };
  }
  const dropped = { ...reply({ content: "" }), eval_count: 26 };
  const good = reply({ tool_calls: [{ function: { name: "system_info", arguments: { topic: "disk" } } }] });

  // Eval 2026-11-29 (a-side-by-side, f-delete-installer, m-study): the model's first call named a tool the router had
  // not offered (focus_window); Ollama drops a call to a tool it was not given, so the reply came back empty. The
  // thinking retry then spent all 512 reply tokens thinking and the task ended brain_failed with no step at all.
  it("asks again without thinking, naming the tools it has, when Ollama drops a call", async () => {
    const offered = TOOLS.filter((t) => ["find_files", "delete_to_recycle_bin", "answer"].includes(t.name));
    const { brain, chats, logs } = sequenced([() => dropped, () => good]);
    expect(await brain.next({ messages: MESSAGES, tools: offered })).toEqual({ call: { name: "system_info", args: { topic: "disk" } } });
    expect(chats.map((c) => c.think)).toEqual([false, false]);
    const first = chats[0]!.messages as { role: string; content: string }[];
    const second = chats[1]!.messages as { role: string; content: string }[];
    expect(second.slice(0, first.length)).toEqual(first);
    const note = second[second.length - 1]!;
    expect(note.role).toBe("user");
    expect(note.content).toContain("find_files, delete_to_recycle_bin, answer");
    expect(logs).toContain("brain_retry_tools");
  });

  // Eval 2026-11-29 (t-discord-hi, w-yt-lofi): the local model wrote the tool's name instead of calling it.
  it("takes plain text as the answer without an Answer: label, in one request", async () => {
    for (const [said, want] of [["Answer: Sent hi.", "Sent hi."], [".answer\nI searched YouTube.", "I searched YouTube."], ["answer: Done", "Done"], ["The answer is 4.", "The answer is 4."], ["Answer the phone.", "Answer the phone."]] as const) {
      const { brain, chats } = sequenced([() => reply({ content: said })]);
      expect(await brain.next({ messages: MESSAGES, tools: TOOLS }), said).toEqual({ text: want });
      expect(chats).toHaveLength(1);
    }
  });

  it("asks once more with thinking on when the call is dropped again (empty reply, tokens spent)", async () => {
    const { brain, chats, logs } = sequenced([() => dropped, () => dropped, (body) => (body.think === true ? good : dropped)]);
    expect(await brain.next({ messages: MESSAGES, tools: TOOLS })).toEqual({ call: { name: "system_info", args: { topic: "disk" } } });
    expect(chats.map((c) => c.think)).toEqual([false, false, true]);
    expect(logs).toContain("brain_retry_thinking");
  });

  it("does not retry an empty reply that spent no tokens", async () => {
    const chats: unknown[] = [];
    const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith("/api/tags")) return json(TAGS_OK);
      chats.push(init?.body);
      return json({ ...reply({ content: "" }), eval_count: 0 });
    }) as typeof fetch;
    const brain = new OllamaToolBrain({ port: 11434, model: "qwen3:8b", fetch: fakeFetch, timeoutMs: 5000, log: { info: () => {}, warn: () => {}, error: () => {} }, now: () => 0 });
    await expect(brain.next({ messages: MESSAGES, tools: TOOLS })).rejects.toEqual(new BrainError("bad_reply"));
    expect(chats.length).toBe(1);
  });

  it("refuses a hosted model before sending anything to chat", async () => {
    const { brain, seen } = rig(reply({ content: "x" }), { model: "qwen3:8b-cloud" });
    await expect(brain.next({ messages: MESSAGES, tools: TOOLS })).rejects.toEqual(new BrainError("not_local"));
    expect(seen.some((s) => s.url.endsWith("/api/chat"))).toBe(false);
  });

  it("refuses a model that is not installed", async () => {
    const { brain, seen } = rig(reply({ content: "x" }), { tags: { models: [{ name: "llama3:latest" }] } });
    await expect(brain.next({ messages: MESSAGES, tools: TOOLS })).rejects.toEqual(new BrainError("model_missing"));
    expect(seen.some((s) => s.url.endsWith("/api/chat"))).toBe(false);
  });

  it("logs numbers only, never what was said or read", async () => {
    const { brain, logs } = rig(reply({ tool_calls: [{ function: { name: "answer", arguments: { text: "secret answer" } } }] }));
    await brain.next({ messages: [...MESSAGES, { role: "tool", name: "read_file", content: "secret file text" }], tools: TOOLS });
    const text = JSON.stringify(logs);
    expect(text).not.toContain("secret");
    expect(logs.find((l) => l.event === "brain_ask")?.data).toEqual({ ms: expect.any(Number), promptTokens: 900, outputTokens: 20 });
  });
});
