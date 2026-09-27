import { describe, expect, it } from "vitest";
import { guardedFetch, localPageUrl, pinnedModelUrl } from "../src/core/netGuard";
import type { Logger } from "../src/core/log";
import { MATCH_MODEL } from "../src/core/matchModel";
import { VOICE_MODEL } from "../src/core/voiceModel";

function recordingLog(lines: { event: string; data?: Record<string, unknown> }[]): Logger {
  const push = (event: string, data?: Record<string, unknown>) => void lines.push({ event, data });
  return { info: push, warn: push, error: push };
}

describe("localPageUrl", () => {
  it("lets the bar load its own files and nothing from the network", () => {
    expect(localPageUrl("file:///D:/app/dist/renderer/popup.html")).toBe(true);
    expect(localPageUrl("devtools://devtools/bundled/inspector.html")).toBe(true);
    expect(localPageUrl("blob:file:///1234")).toBe(true);
    expect(localPageUrl("https://www.google.com/")).toBe(false);
    expect(localPageUrl("http://127.0.0.1:8080/")).toBe(false);
    expect(localPageUrl("wss://example.com/")).toBe(false);
  });
});

describe("pinnedModelUrl", () => {
  it("allows only the pinned revision of the pinned models", () => {
    const base = (m: typeof VOICE_MODEL) => `https://huggingface.co/${m.repo}/resolve/${m.revision}/`;
    expect(pinnedModelUrl(`${base(VOICE_MODEL)}${VOICE_MODEL.files[0]!.name}`)).toBe(true);
    expect(pinnedModelUrl(`${base(MATCH_MODEL)}${MATCH_MODEL.files[0]!.name}`)).toBe(true);
    expect(pinnedModelUrl(`https://huggingface.co/${MATCH_MODEL.repo}/resolve/main/${MATCH_MODEL.files[0]!.name}`)).toBe(false);
    expect(pinnedModelUrl(`${base(MATCH_MODEL)}other.gguf`)).toBe(false);
    expect(pinnedModelUrl("https://evil.example/huggingface.co/")).toBe(false);
  });
});

describe("guardedFetch", () => {
  const ok: typeof fetch = (async () => new Response("ok")) as typeof fetch;

  it("passes allowed requests through", async () => {
    const res = await guardedFetch(() => true, recordingLog([]), ok)("https://huggingface.co/x");
    expect(await res.text()).toBe("ok");
  });

  it("refuses everything else and logs the host only", async () => {
    const lines: { event: string; data?: Record<string, unknown> }[] = [];
    const f = guardedFetch(() => false, recordingLog(lines), ok);
    await expect(f("https://tracker.example/collect?user=secret")).rejects.toThrow(/blocked/);
    expect(lines).toEqual([{ event: "network_blocked", data: { host: "tracker.example", from: "main" } }]);
  });
});
