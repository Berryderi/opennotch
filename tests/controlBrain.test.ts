import { describe, expect, it } from "vitest";
import { type Brain, BrainError, OllamaBrain, ollamaUrlAllowed } from "../src/core/control/brain";
import { AGENT_CONTEXT_TOKENS } from "../src/core/agent/ollamaToolBrain";
import type { Logger } from "../src/core/log";

const PORT = 11434;
const BASE = `http://127.0.0.1:${PORT}`;
const SCHEMA = { type: "object", properties: { n: { type: "number" } } };

interface Call {
  url: string;
  method: string;
  body: Record<string, unknown> | null;
  signal: AbortSignal | undefined;
  redirect: RequestRedirect | undefined;
}

type Handler = (call: Call) => Response | Promise<Response>;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function rig(handler: Handler, opts: { model?: string; timeoutMs?: number; port?: number; contextTokens?: number } = {}) {
  const calls: Call[] = [];
  const logs: { event: string; data: Record<string, unknown> }[] = [];
  const log: Logger = {
    info: (event, data) => logs.push({ event, data: data ?? {} }),
    warn: (event, data) => logs.push({ event, data: data ?? {} }),
    error: (event, data) => logs.push({ event, data: data ?? {} }),
  };
  let t = 1000;
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const call: Call = {
      url: String(input),
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null,
      signal: init?.signal ?? undefined,
      redirect: init?.redirect,
    };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
  const brain = new OllamaBrain({
    port: opts.port ?? PORT,
    model: opts.model ?? "qwen3:8b",
    fetch: fakeFetch,
    timeoutMs: opts.timeoutMs ?? 5000,
    log,
    now: () => (t += 25),
    ...(opts.contextTokens !== undefined ? { contextTokens: opts.contextTokens } : {}),
  });
  return { brain, calls, logs };
}

const TAGS_OK = { models: [{ name: "qwen3:8b", model: "qwen3:8b" }, { name: "llama3:latest" }] };
const CHAT_OK = (content: string) => ({
  model: "qwen3:8b",
  message: { role: "assistant", content },
  done: true,
  prompt_eval_count: 120,
  eval_count: 17,
});

/** Routes by path like a tiny Ollama. */
function ollama(over: { tags?: unknown; chat?: unknown; tagsStatus?: number; chatStatus?: number } = {}): Handler {
  return (call) => {
    if (call.url.endsWith("/api/tags")) return json(over.tags ?? TAGS_OK, over.tagsStatus ?? 200);
    if (call.url.endsWith("/api/chat")) return json(over.chat ?? CHAT_OK('{"n":3}'), over.chatStatus ?? 200);
    if (call.url.endsWith("/api/generate")) return json({ done: true });
    return json({}, 404);
  };
}

describe("OllamaBrain: redirects", () => {
  it("never follows one: a listener on the port must not be able to send what was said somewhere else", async () => {
    const { brain, calls } = rig(ollama());
    await brain.status();
    await brain.warm();
    await brain.ask({ system: "s", user: "u", schema: SCHEMA, maxTokens: 10 });
    await brain.unload();
    expect(calls.length).toBeGreaterThanOrEqual(4);
    for (const call of calls) expect(call.redirect, call.url).toBe("error");
  });
});

describe("OllamaBrain.status", () => {
  it("is ok when the model is installed", async () => {
    const { brain, calls } = rig(ollama());
    expect(await brain.status()).toEqual({ ok: true, model: "qwen3:8b" });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`${BASE}/api/tags`);
    expect(calls[0]!.method).toBe("GET");
  });

  it("is unreachable when the connection fails", async () => {
    const { brain } = rig(() => Promise.reject(new TypeError("fetch failed")));
    expect(await brain.status()).toEqual({ ok: false, reason: "unreachable" });
  });

  it("is unreachable on an HTTP error or a body that is not the tag list", async () => {
    expect(await rig(ollama({ tagsStatus: 500 })).brain.status()).toEqual({ ok: false, reason: "unreachable" });
    expect(await rig(ollama({ tags: { nope: 1 } })).brain.status()).toEqual({ ok: false, reason: "unreachable" });
    expect(await rig(() => new Response("<html>", { status: 200 })).brain.status()).toEqual({
      ok: false,
      reason: "unreachable",
    });
  });

  it("is unreachable when the request times out", async () => {
    const { brain } = rig(
      (call) =>
        new Promise<Response>((_, reject) => {
          call.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        }),
      { timeoutMs: 20 },
    );
    expect(await brain.status()).toEqual({ ok: false, reason: "unreachable" });
  });

  it("is model_missing when the model is not installed", async () => {
    const { brain } = rig(ollama({ tags: { models: [{ name: "llama3:latest" }] } }));
    expect(await brain.status()).toEqual({ ok: false, reason: "model_missing" });
  });

  it("matches an untagged model name against :latest", async () => {
    const { brain } = rig(ollama(), { model: "llama3" });
    expect(await brain.status()).toEqual({ ok: true, model: "llama3" });
  });

  it("is not_local when the entry points at a remote host or remote model", async () => {
    for (const extra of [{ remote_host: "https://ollama.com:443" }, { remote_model: "gpt-oss:120b" }]) {
      const { brain } = rig(ollama({ tags: { models: [{ name: "qwen3:8b", ...extra }] } }));
      expect(await brain.status()).toEqual({ ok: false, reason: "not_local" });
    }
  });

  it("is not_local when the name contains cloud, even if the entry looks plain", async () => {
    const entry = ollama({ tags: { models: [{ name: "gpt-oss:120b-cloud" }] } });
    expect(await rig(entry, { model: "gpt-oss:120b-cloud" }).brain.status()).toEqual({ ok: false, reason: "not_local" });
    // a configured name with "cloud" is refused before the list even matters
    const { brain, calls } = rig(ollama({ tags: { models: [] } }), { model: "Qwen3-CLOUD" });
    expect(await brain.status()).toEqual({ ok: false, reason: "not_local" });
    expect(calls.length).toBeLessThanOrEqual(1);
  });

  it("never logs the model name", async () => {
    const { brain, logs } = rig(ollama());
    await brain.status();
    expect(JSON.stringify(logs)).not.toContain("qwen3");
  });
});

describe("OllamaBrain.ask", () => {
  const req = { system: "SYS", user: "USER WORDS", schema: SCHEMA, maxTokens: 200 };

  it("posts the documented chat request and returns the parsed JSON", async () => {
    const { brain, calls } = rig(ollama());
    expect(await brain.ask(req)).toEqual({ n: 3 });
    const chat = calls.find((c) => c.url.endsWith("/api/chat"))!;
    expect(chat.url).toBe(`${BASE}/api/chat`);
    expect(chat.method).toBe("POST");
    expect(chat.body).toEqual({
      model: "qwen3:8b",
      messages: [
        { role: "system", content: "SYS" },
        { role: "user", content: "USER WORDS" },
      ],
      stream: false,
      think: false,
      format: SCHEMA,
      options: { temperature: 0, num_ctx: 4096, num_predict: 200 },
      keep_alive: "10m",
    });
    expect(chat.signal).toBeDefined();
  });

  it("checks the model is present and local once, before the first question", async () => {
    const { brain, calls } = rig(ollama());
    await brain.ask(req);
    await brain.ask(req);
    expect(calls.filter((c) => c.url.endsWith("/api/tags"))).toHaveLength(1);
    expect(calls.filter((c) => c.url.endsWith("/api/chat"))).toHaveLength(2);
    expect(calls[0]!.url.endsWith("/api/tags")).toBe(true);
  });

  it("refuses a model that is not local without sending the question", async () => {
    const { brain, calls } = rig(ollama({ tags: { models: [{ name: "qwen3:8b", remote_host: "https://x" }] } }));
    await expect(brain.ask(req)).rejects.toMatchObject({ name: "BrainError", code: "not_local" });
    expect(calls.some((c) => c.url.endsWith("/api/chat"))).toBe(false);
  });

  it("refuses a missing model, and checks again next time", async () => {
    let installed = false;
    const handler: Handler = (call) =>
      call.url.endsWith("/api/tags")
        ? json({ models: installed ? [{ name: "qwen3:8b" }] : [] })
        : json(CHAT_OK('{"n":1}'));
    const { brain } = rig(handler);
    await expect(brain.ask(req)).rejects.toMatchObject({ code: "model_missing" });
    installed = true;
    expect(await brain.ask(req)).toEqual({ n: 1 });
  });

  it("rejects on an HTTP error", async () => {
    const { brain } = rig(ollama({ chatStatus: 500 }));
    await expect(brain.ask(req)).rejects.toMatchObject({ name: "BrainError", code: "http" });
  });

  it("rejects when the connection fails", async () => {
    const handler: Handler = (call) =>
      call.url.endsWith("/api/tags") ? json(TAGS_OK) : Promise.reject(new TypeError("fetch failed"));
    const { brain } = rig(handler);
    await expect(brain.ask(req)).rejects.toMatchObject({ code: "unreachable" });
  });

  it("rejects on timeout by aborting the request", async () => {
    let aborted = false;
    const handler: Handler = (call) => {
      if (call.url.endsWith("/api/tags")) return json(TAGS_OK);
      return new Promise<Response>((_, reject) => {
        call.signal?.addEventListener("abort", () => {
          aborted = true;
          reject(new DOMException("aborted", "AbortError"));
        });
      });
    };
    const { brain } = rig(handler, { timeoutMs: 20 });
    await expect(brain.ask(req)).rejects.toMatchObject({ code: "timeout" });
    expect(aborted).toBe(true);
  });

  it("times out while the body is still being read", async () => {
    const handler: Handler = (call) => {
      if (call.url.endsWith("/api/tags")) return json(TAGS_OK);
      const stream = new ReadableStream({
        start(controller) {
          call.signal?.addEventListener("abort", () => controller.error(new DOMException("aborted", "AbortError")));
        },
      });
      return new Response(stream, { status: 200 });
    };
    const { brain } = rig(handler, { timeoutMs: 20 });
    await expect(brain.ask(req)).rejects.toMatchObject({ code: "timeout" });
  });

  it("rejects content that is not JSON, or an empty reply", async () => {
    for (const content of ["not json", "", "   "]) {
      const { brain } = rig(ollama({ chat: CHAT_OK(content) }));
      await expect(brain.ask(req)).rejects.toMatchObject({ code: "bad_reply" });
    }
    const { brain } = rig(ollama({ chat: { done: true } }));
    await expect(brain.ask(req)).rejects.toMatchObject({ code: "bad_reply" });
  });

  it("returns whatever JSON the model produced (callers validate)", async () => {
    const { brain } = rig(ollama({ chat: CHAT_OK("[1,2,3]") }));
    expect(await brain.ask(req)).toEqual([1, 2, 3]);
  });

  it("logs brain_ask with timing and token counts only", async () => {
    const { brain, logs } = rig(ollama());
    await brain.ask(req);
    const entry = logs.find((l) => l.event === "brain_ask")!;
    expect(entry.data).toEqual({ ms: expect.any(Number), promptTokens: 120, outputTokens: 17 });
    const all = JSON.stringify(logs);
    expect(all).not.toContain("USER WORDS");
    expect(all).not.toContain("SYS");
    expect(all).not.toContain("qwen3");
  });

  it("logs a failure by code only", async () => {
    const { brain, logs } = rig(ollama({ chat: CHAT_OK("USER WORDS but not json") }));
    await expect(brain.ask(req)).rejects.toBeInstanceOf(BrainError);
    const entry = logs.find((l) => l.event === "brain_failed")!;
    expect(entry.data).toEqual({ code: "bad_reply", ms: expect.any(Number) });
    expect(JSON.stringify(logs)).not.toContain("USER WORDS");
  });

  it("is usable as a Brain", async () => {
    const { brain } = rig(ollama());
    const asBrain: Brain = brain;
    expect(await asBrain.ask(req)).toEqual({ n: 3 });
  });
});

describe("one context size for every call (the PC agent on)", () => {
  // Ollama reloads the model when num_ctx changes between calls: measured 2026-11-12, 4-6 s per switch on this PC.
  it("asks and warms with the given size, so the planner, grounding and the agent share one loaded model", async () => {
    const { brain, calls } = rig(ollama(), { contextTokens: AGENT_CONTEXT_TOKENS });
    await brain.warm();
    await brain.ask({ system: "S", user: "U", schema: SCHEMA, maxTokens: 50 });
    expect(calls[0]!.body).toEqual({ model: "qwen3:8b", prompt: "", stream: false, keep_alive: "10m", options: { num_ctx: AGENT_CONTEXT_TOKENS } });
    expect((calls.find((c) => c.url.endsWith("/api/chat"))!.body!.options as { num_ctx: number }).num_ctx).toBe(AGENT_CONTEXT_TOKENS);
  });

  it("the agent's own size is that size", () => {
    expect(AGENT_CONTEXT_TOKENS).toBe(8192);
  });
});

describe("OllamaBrain.warm and unload", () => {
  it("warm loads the model with an empty prompt, keep_alive, and the context size the questions use", async () => {
    const { brain, calls } = rig(ollama());
    await brain.warm();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`${BASE}/api/generate`);
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.body).toEqual({ model: "qwen3:8b", prompt: "", stream: false, keep_alive: "10m", options: { num_ctx: 4096 } });
  });

  it("warms at the same num_ctx a question asks with, so the first question does not reload the model", async () => {
    // Without a size Ollama loads at its own default (40,960 for qwen3:8b on Ollama 0.40.16), and the first question
    // at 4,096 then reloads it: measured 2026-11-12, 17 s to warm plus 6.2 s on the first question.
    const { brain, calls } = rig(ollama());
    await brain.warm();
    await brain.ask({ system: "S", user: "U", schema: SCHEMA, maxTokens: 50 });
    const warmCtx = (calls[0]!.body!.options as { num_ctx: number }).num_ctx;
    const askCtx = (calls.find((c) => c.url.endsWith("/api/chat"))!.body!.options as { num_ctx: number }).num_ctx;
    expect(warmCtx).toBe(askCtx);
  });

  it("unload sets keep_alive to 0", async () => {
    const { brain, calls } = rig(ollama());
    await brain.unload();
    expect(calls[0]!.url).toBe(`${BASE}/api/generate`);
    expect(calls[0]!.body).toEqual({ model: "qwen3:8b", prompt: "", stream: false, keep_alive: 0 });
  });

  it("warm and unload reject on failure so the caller can log and carry on", async () => {
    const { brain } = rig(() => json({}, 500));
    await expect(brain.warm()).rejects.toMatchObject({ code: "http" });
    await expect(brain.unload()).rejects.toMatchObject({ code: "http" });
  });

  it("warm refuses a cloud model name without any request", async () => {
    const { brain, calls } = rig(ollama(), { model: "gpt-oss:120b-cloud" });
    await expect(brain.warm()).rejects.toMatchObject({ code: "not_local" });
    expect(calls).toHaveLength(0);
  });
});

describe("ollamaUrlAllowed", () => {
  it("allows exactly the three loopback endpoints on the configured port", () => {
    for (const p of ["chat", "tags", "generate"]) {
      expect(ollamaUrlAllowed(`http://127.0.0.1:11434/api/${p}`, 11434)).toBe(true);
    }
    expect(ollamaUrlAllowed("http://127.0.0.1:8080/api/chat", 8080)).toBe(true);
  });

  it("refuses look-alikes and everything else", () => {
    const bad = [
      "http://127.0.0.1.evil.com:11434/api/chat",
      "http://127.0.0.1.evil.com/api/chat",
      "http://localhost:11434/api/chat",
      "http://[::1]:11434/api/chat",
      "http://0.0.0.0:11434/api/chat",
      "http://127.0.0.2:11434/api/chat",
      "https://127.0.0.1:11434/api/chat",
      "http://127.0.0.1:11435/api/chat",
      "http://127.0.0.1/api/chat",
      "http://127.0.0.1:11434/api/pull",
      "http://127.0.0.1:11434/api/delete",
      "http://127.0.0.1:11434/api/embed",
      "http://127.0.0.1:11434/api/chat/",
      "http://127.0.0.1:11434/api/chat?x=1",
      "http://127.0.0.1:11434/api/chat#frag",
      "http://127.0.0.1:11434/api/chat/extra",
      "http://127.0.0.1:11434/api/chatx",
      "http://127.0.0.1:11434/api/../api/pull",
      "http://127.0.0.1:11434/API/chat",
      "http://user:pw@127.0.0.1:11434/api/chat",
      "http://evil.com@127.0.0.1:11434/api/chat",
      "http://127.0.0.1:11434@evil.com/api/chat",
      "http://127.0.0.1:11434/api/chat ",
      " http://127.0.0.1:11434/api/chat",
      "HTTP://127.0.0.1:11434/api/chat",
      "http://127.0.0.1:011434/api/chat",
      "http://127.0.0.1:11434//api/chat",
      "",
      "not a url",
      "file:///api/chat",
    ];
    for (const url of bad) expect(ollamaUrlAllowed(url, 11434), url).toBe(false);
  });

  it("refuses everything when the port is not a valid port", () => {
    for (const port of [0, -1, 65536, 1.5, Number.NaN]) {
      expect(ollamaUrlAllowed(`http://127.0.0.1:${port}/api/chat`, port)).toBe(false);
    }
  });
});
