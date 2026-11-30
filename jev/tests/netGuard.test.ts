import { describe, expect, it } from "vitest";
import { guardedFetch, localPageUrl, pinnedModelUrl, urlIsPinned } from "../src/core/netGuard";
import type { Logger } from "../src/core/log";
import { MATCH_MODEL } from "../src/core/matchModel";
import { VOICE_MODEL, type VoiceModel } from "../src/core/voiceModel";

/** A model with a file that has neither its own `url` nor a repo/revision to fall back to: `fileUrl` throws on it. */
const malformedModel: VoiceModel = { id: "broken", files: [{ name: "x.bin", bytes: 1, sha256: "a".repeat(64) }] };

/** A model pinned by its file's own URL (not repo/revision), to test exact-URL pins without a real one in the app. */
const urlPinnedModel: VoiceModel = {
  id: "url-pinned",
  files: [{ name: "m.task", bytes: 1, sha256: "b".repeat(64), url: "https://storage.example/models/m.task?generation=1683136941916318" }],
};
const URL_PIN = urlPinnedModel.files[0]!.url!;

/** The head pointer's old downloads (face landmarker, "open" keyword model): removed with it, so refused now. */
const FORMER_FACE_URL =
  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task?generation=1683136941916318";
const FORMER_KWS_BASE =
  "https://huggingface.co/mobilebytesensei/sherpa-onnx-kws-zipformer-gigaspeech-3.3M/resolve/e8ca74a794ce66e38a100e7c60c0214189ff4100/";
const FORMER_KWS_FILES = [
  "encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx",
  "decoder-epoch-12-avg-2-chunk-16-left-64.onnx",
  "joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx",
  "tokens.txt",
];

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

  it("refuses the removed head pointer's face model url", () => {
    expect(pinnedModelUrl(FORMER_FACE_URL)).toBe(false);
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

  it("refuses each file of the removed head pointer's keyword model", () => {
    for (const name of FORMER_KWS_FILES) expect(pinnedModelUrl(`${FORMER_KWS_BASE}${name}`)).toBe(false);
  });
});

describe("urlIsPinned", () => {
  it("fails closed: a malformed model entry never throws, it just doesn't match", () => {
    expect(() => urlIsPinned("https://example.com/x.bin", [malformedModel])).not.toThrow();
    expect(urlIsPinned("https://example.com/x.bin", [malformedModel])).toBe(false);
  });

  it("still matches a good entry alongside a malformed one", () => {
    expect(urlIsPinned(URL_PIN, [malformedModel, urlPinnedModel])).toBe(true);
  });

  it("matches a url-pinned file only by its exact url", () => {
    expect(urlIsPinned(URL_PIN, [urlPinnedModel])).toBe(true);
    expect(urlIsPinned(URL_PIN.split("?")[0]!, [urlPinnedModel])).toBe(false);
    expect(urlIsPinned(URL_PIN.replace(/generation=\d+/, "generation=1"), [urlPinnedModel])).toBe(false);
    expect(urlIsPinned(`${URL_PIN}&extra=1`, [urlPinnedModel])).toBe(false);
    expect(urlIsPinned(URL_PIN.replace("m.task", "other.task"), [urlPinnedModel])).toBe(false);
    expect(urlIsPinned(URL_PIN.replace("https://", "http://"), [urlPinnedModel])).toBe(false);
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
