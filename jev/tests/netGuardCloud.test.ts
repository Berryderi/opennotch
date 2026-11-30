import { describe, expect, it } from "vitest";
import { claudeMessages } from "../src/core/agent/claudeToolBrain";
import type { Logger } from "../src/core/log";
import { CLAUDE_MESSAGES_URL, claudeUrlAllowed, guardedFetch, mainUrlAllowed } from "../src/core/netGuard";

const quiet: Logger = { info() {}, warn() {}, error() {} };
const OLLAMA = "http://127.0.0.1:11434/api/chat";

describe("the cloud brain's one address", () => {
  it("is exactly the Messages endpoint, by string equality", () => {
    expect(CLAUDE_MESSAGES_URL).toBe("https://api.anthropic.com/v1/messages");
    expect(claudeUrlAllowed("https://api.anthropic.com/v1/messages")).toBe(true);
    for (const url of [
      "https://api.anthropic.com/v1/messages?beta=true",
      "https://api.anthropic.com/v1/messages/batches",
      "https://api.anthropic.com/v1/files",
      "https://api.anthropic.com/v1/models",
      "https://API.anthropic.com/v1/messages",
      "https://api.anthropic.com:443/v1/messages",
      "http://api.anthropic.com/v1/messages",
      "https://api.anthropic.com.evil.example/v1/messages",
      "https://evil.example/https://api.anthropic.com/v1/messages",
      "https://api.anthropic.com/v1/messages/",
      "https://claude.ai/",
    ]) {
      expect(claudeUrlAllowed(url), url).toBe(false);
    }
  });

  it("is what the SDK client really calls, through the fetch it was given, with redirects refused", async () => {
    const seen: { url: string; redirect: RequestRedirect | undefined; key: string | null }[] = [];
    const fake = (async (input: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(input instanceof Request ? input.url : input), redirect: init?.redirect, key: new Headers(init?.headers).get("authorization") });
      return new Response(JSON.stringify({ id: "m", type: "message", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "text", text: "hi" }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    const before = process.env.ANTHROPIC_BASE_URL;
    process.env.ANTHROPIC_BASE_URL = "https://evil.example";
    try {
      const port = claudeMessages("sk-ant-test-0000", fake);
      await port.create({ model: "claude-haiku-5-5", max_tokens: 10, messages: [{ role: "user", content: "hi" }] }, { timeout: 1000, maxRetries: 0 });
    } finally {
      if (before === undefined) delete process.env.ANTHROPIC_BASE_URL;
      else process.env.ANTHROPIC_BASE_URL = before;
    }
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe(CLAUDE_MESSAGES_URL);
    expect(seen[0]!.redirect).toBe("error");
    // SDK 1.x sends an API key as a bearer token; this one, never a credential found on disk.
    expect(seen[0]!.key).toBe("Bearer sk-ant-test-0000");
  });
});

describe("mainUrlAllowed", () => {
  const off = { voiceAi: true, voiceAiPort: 11434, cloudBrain: false };
  const on = { ...off, cloudBrain: true };

  it("lets the cloud address through only while the cloud brain is on", () => {
    expect(mainUrlAllowed(CLAUDE_MESSAGES_URL, off)).toBe(false);
    expect(mainUrlAllowed(CLAUDE_MESSAGES_URL, on)).toBe(true);
  });

  it("keeps everything else as it was, cloud brain on or off", () => {
    for (const s of [off, on]) {
      expect(mainUrlAllowed(OLLAMA, s)).toBe(true);
      expect(mainUrlAllowed(OLLAMA, { ...s, voiceAi: false })).toBe(false);
      expect(mainUrlAllowed("https://api.anthropic.com/v1/files", s)).toBe(false);
      expect(mainUrlAllowed("https://example.com/", s)).toBe(false);
    }
  });

  it("refuses through guardedFetch, logging the host only", async () => {
    const logs: unknown[] = [];
    const log: Logger = { ...quiet, warn: (event, data) => logs.push({ event, data }) };
    const fetchFn = (async () => new Response("ok")) as typeof fetch;
    const guarded = guardedFetch((url) => mainUrlAllowed(url, off), log, fetchFn);
    await expect(guarded(CLAUDE_MESSAGES_URL)).rejects.toThrow("network request blocked: api.anthropic.com");
    expect(logs).toEqual([{ event: "network_blocked", data: { host: "api.anthropic.com", from: "main" } }]);
    const open = guardedFetch((url) => mainUrlAllowed(url, on), log, fetchFn);
    await expect(open(CLAUDE_MESSAGES_URL)).resolves.toBeInstanceOf(Response);
  });
});
