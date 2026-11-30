import { describe, expect, it } from "vitest";
import { guardedFetch, localPageUrl, pinnedModelUrl, urlIsPinned } from "../src/core/netGuard";
import type { Logger } from "../src/core/log";
import { FACE_MODEL, KWS_MODEL } from "../src/core/gaze/models";
import { MATCH_MODEL } from "../src/core/matchModel";
import { VOICE_MODEL, type VoiceModel } from "../src/core/voiceModel";

/** A model with a file that has neither its own `url` nor a repo/revision to fall back to: `fileUrl` throws on it. */
const malformedModel: VoiceModel = { id: "broken", files: [{ name: "x.bin", bytes: 1, sha256: "a".repeat(64) }] };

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

  it("allows the exact pinned FACE_MODEL url (Google Storage, generation-pinned)", () => {
    expect(pinnedModelUrl(FACE_MODEL.files[0]!.url!)).toBe(true);
  });

  it("refuses the face model's path without its generation query", () => {
    const withoutQuery = FACE_MODEL.files[0]!.url!.split("?")[0]!;
    expect(pinnedModelUrl(withoutQuery)).toBe(false);
  });

  it("refuses the face model's path at another generation", () => {
    const otherGeneration = FACE_MODEL.files[0]!.url!.replace(/generation=\d+/, "generation=1");
    expect(pinnedModelUrl(otherGeneration)).toBe(false);
  });

  it("refuses the face model's url with an extra query parameter", () => {
    expect(pinnedModelUrl(`${FACE_MODEL.files[0]!.url!}&extra=1`)).toBe(false);
  });

  it("refuses another path on storage.googleapis.com", () => {
    const otherPath = FACE_MODEL.files[0]!.url!.replace("face_landmarker.task", "other.task");
    expect(pinnedModelUrl(otherPath)).toBe(false);
  });

  it("refuses http:// instead of https:// for the face model", () => {
    expect(pinnedModelUrl(FACE_MODEL.files[0]!.url!.replace("https://", "http://"))).toBe(false);
  });

  it("allows each Parakeet file at its pinned revision, and nothing of the old Moonshine pin", () => {
    for (const f of VOICE_MODEL.files) {
      expect(pinnedModelUrl(`https://huggingface.co/${VOICE_MODEL.repo}/resolve/${VOICE_MODEL.revision}/${f.name}`)).toBe(true);
    }
    expect(pinnedModelUrl(`https://huggingface.co/${VOICE_MODEL.repo}/resolve/main/encoder.int8.onnx`)).toBe(false);
    expect(pinnedModelUrl(`https://huggingface.co/${VOICE_MODEL.repo}/resolve/${VOICE_MODEL.revision}/encoder.onnx`)).toBe(false);
    expect(
      pinnedModelUrl(
        "https://huggingface.co/csukuangfj/sherpa-onnx-moonshine-tiny-en-int8/resolve/bf2b762c076d8ea61e2af0b3851c9564fb77552e/encode.int8.onnx",
      ),
    ).toBe(false);
  });

  it("allows each pinned KWS_MODEL file at its pinned revision", () => {
    for (const f of KWS_MODEL.files) {
      expect(pinnedModelUrl(`https://huggingface.co/${KWS_MODEL.repo}/resolve/${KWS_MODEL.revision}/${f.name}`)).toBe(true);
    }
  });

  it("refuses a KWS_MODEL file at main or another revision", () => {
    const f = KWS_MODEL.files[0]!;
    expect(pinnedModelUrl(`https://huggingface.co/${KWS_MODEL.repo}/resolve/main/${f.name}`)).toBe(false);
    expect(pinnedModelUrl(`https://huggingface.co/${KWS_MODEL.repo}/resolve/deadbeefdeadbeefdeadbeefdeadbeefdeadbeef/${f.name}`)).toBe(
      false,
    );
  });
});

describe("urlIsPinned", () => {
  it("fails closed: a malformed model entry never throws, it just doesn't match", () => {
    expect(() => urlIsPinned("https://example.com/x.bin", [malformedModel])).not.toThrow();
    expect(urlIsPinned("https://example.com/x.bin", [malformedModel])).toBe(false);
  });

  it("still matches a good entry alongside a malformed one", () => {
    expect(urlIsPinned(FACE_MODEL.files[0]!.url!, [malformedModel, FACE_MODEL])).toBe(true);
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

  it("rejects normally, instead of throwing, when the pinned models include a malformed entry", async () => {
    const lines: { event: string; data?: Record<string, unknown> }[] = [];
    const f = guardedFetch((url) => urlIsPinned(url, [malformedModel]), recordingLog(lines), ok);
    await expect(f("https://example.com/x.bin")).rejects.toThrow(/blocked/);
    expect(lines).toEqual([{ event: "network_blocked", data: { host: "example.com", from: "main" } }]);
  });
});
