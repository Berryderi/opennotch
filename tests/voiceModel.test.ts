import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { downloadModel, modelReady, removeCorruptFiles, VOICE_MODEL, type VoiceModel } from "../src/core/voiceModel";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const content: Record<string, string> = { "a.onnx": "alpha model bytes", "tokens.txt": "tok" };
const model: VoiceModel = {
  id: "test-model",
  repo: "someone/test-model",
  revision: "abc123",
  files: Object.entries(content).map(([name, body]) => ({ name, bytes: body.length, sha256: sha(body) })),
};
const tmpDir = () => path.join(mkdtempSync(path.join(os.tmpdir(), "jl-voice-")), "model");

/** Serves `bodies` by file name; records every URL asked for. */
function fakeFetch(bodies: Record<string, string>, asked: string[] = []): typeof fetch {
  return (async (url: string | URL | Request) => {
    const u = String(url);
    asked.push(u);
    const body = bodies[u.slice(u.lastIndexOf("/") + 1)];
    return body === undefined ? new Response("missing", { status: 404 }) : new Response(body);
  }) as typeof fetch;
}

describe("VOICE_MODEL", () => {
  it("pins a revision and a hash and size for every file", () => {
    expect(VOICE_MODEL.revision).toMatch(/^[0-9a-f]{40}$/);
    for (const f of VOICE_MODEL.files) {
      expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(f.bytes).toBeGreaterThan(0);
    }
  });
});

describe("downloadModel", () => {
  it("downloads every file from the pinned revision, verifies it and reports progress", async () => {
    const dir = tmpDir();
    const asked: string[] = [];
    const progress: number[] = [];
    expect(modelReady(dir, model)).toBe(false);
    await downloadModel(dir, fakeFetch(content, asked), (f) => progress.push(f), model);
    expect(modelReady(dir, model)).toBe(true);
    expect(asked).toEqual([
      "https://huggingface.co/someone/test-model/resolve/abc123/a.onnx",
      "https://huggingface.co/someone/test-model/resolve/abc123/tokens.txt",
    ]);
    expect(progress.at(-1)).toBe(1);
    expect(progress).toEqual([...progress].sort((a, b) => a - b));
  });

  it("rejects a file whose hash does not match and leaves nothing half-written", async () => {
    const dir = tmpDir();
    await expect(downloadModel(dir, fakeFetch({ ...content, "tokens.txt": "tampered" }), () => {}, model)).rejects.toThrow(
      /tokens\.txt/,
    );
    expect(modelReady(dir, model)).toBe(false);
    expect(readdirSync(dir).filter((f) => f.endsWith(".part"))).toEqual([]);
    expect(existsSync(path.join(dir, "tokens.txt"))).toBe(false);
  });

  it("fails on an HTTP error", async () => {
    await expect(downloadModel(tmpDir(), fakeFetch({ "a.onnx": content["a.onnx"]! }), () => {}, model)).rejects.toThrow(/404/);
  });

  it("skips files that are already in place", async () => {
    const dir = tmpDir();
    await downloadModel(dir, fakeFetch(content), () => {}, model);
    const asked: string[] = [];
    await downloadModel(dir, fakeFetch(content, asked), () => {}, model);
    expect(asked).toEqual([]);
  });
});

describe("downloadModel failures", () => {
  it("says 100% only after every file is verified", async () => {
    const progress: number[] = [];
    await downloadModel(tmpDir(), fakeFetch(content), (f) => progress.push(f), model);
    expect(progress.slice(0, -1).every((f) => f < 1)).toBe(true);
    expect(progress.at(-1)).toBe(1);
  });

  it("gives up on a download that stops sending data", async () => {
    const stalled = (async () => new Response(new ReadableStream({ start() {} }))) as unknown as typeof fetch;
    const dir = tmpDir();
    await expect(downloadModel(dir, stalled, () => {}, model, 50)).rejects.toThrow(/stalled/);
    expect(readdirSync(dir).filter((f) => f.endsWith(".part"))).toEqual([]);
  });

  it("rejects cleanly when the file cannot be written", async () => {
    const dir = tmpDir();
    mkdirSync(path.join(dir, "a.onnx.part"), { recursive: true }); // A folder where the file should go.
    await expect(downloadModel(dir, fakeFetch(content), () => {}, model)).rejects.toThrow();
  });
});

describe("removeCorruptFiles", () => {
  it("deletes files whose contents no longer match, so the model reads as missing", async () => {
    const dir = tmpDir();
    await downloadModel(dir, fakeFetch(content), () => {}, model);
    writeFileSync(path.join(dir, "a.onnx"), "alpha model bytez"); // Same size, different bytes.
    expect(modelReady(dir, model)).toBe(true);
    expect(await removeCorruptFiles(dir, model)).toEqual(["a.onnx"]);
    expect(modelReady(dir, model)).toBe(false);
    expect(existsSync(path.join(dir, "tokens.txt"))).toBe(true);
  });
});

describe("modelReady", () => {
  it("is false when a file has the wrong size", async () => {
    const dir = tmpDir();
    await downloadModel(dir, fakeFetch(content), () => {}, model);
    writeFileSync(path.join(dir, "a.onnx"), "short");
    expect(modelReady(dir, model)).toBe(false);
  });
});
