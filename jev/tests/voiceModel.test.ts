import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { downloadModel, fileUrl, modelReady, recogniserConfig, removeCorruptFiles, VOICE_MODEL, type VoiceModel } from "../src/core/voiceModel";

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

  it("is Parakeet TDT 0.6B v2 int8 at the checked commit, with exactly the checked files", () => {
    expect(VOICE_MODEL.repo).toBe("csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8");
    expect(VOICE_MODEL.revision).toBe("84b478d541cdbf0c296a7ab5f1e20a6f8f998114");
    expect(VOICE_MODEL.files).toEqual([
      { name: "encoder.int8.onnx", bytes: 652_282_309, sha256: "92a10bd9c23936ea0566c29f963bc57c2a5df4261b6a8921c39abea66557ca8b" },
      { name: "decoder.int8.onnx", bytes: 7_257_753, sha256: "4d097bae3bac5c96018d5293ba39f1b657296102b142affda40378f38b020f41" },
      { name: "joiner.int8.onnx", bytes: 1_739_080, sha256: "77a29f3e5ac7d37074e0af465391b80f314015d5b97f0f90c6c7767f1d56f428" },
      { name: "tokens.txt", bytes: 9_384, sha256: "ec182b70dd42113aff6c5372c75cac58c952443eb22322f57bbd7f53977d497d" },
    ]);
  });
});

describe("recogniserConfig", () => {
  it("loads the pinned files as a NeMo transducer, greedy, 2 threads on the CPU, no hotwords", () => {
    const dir = path.join("C:", "models", "parakeet");
    const config = recogniserConfig(dir) as {
      featConfig: unknown;
      modelConfig: { transducer: Record<string, string>; tokens: string; modelType: string; numThreads: number; provider: string };
      decodingMethod: string;
    };
    expect(config.featConfig).toEqual({ sampleRate: 16_000, featureDim: 80 });
    expect(config.modelConfig.transducer).toEqual({
      encoder: path.join(dir, "encoder.int8.onnx"),
      decoder: path.join(dir, "decoder.int8.onnx"),
      joiner: path.join(dir, "joiner.int8.onnx"),
    });
    expect(config.modelConfig.tokens).toBe(path.join(dir, "tokens.txt"));
    expect(config.modelConfig.modelType).toBe("nemo_transducer");
    expect(config.modelConfig.numThreads).toBe(2);
    expect(config.modelConfig.provider).toBe("cpu");
    expect(config.decodingMethod).toBe("greedy_search");
    expect(JSON.stringify(config)).not.toMatch(/hotword/i);
    // Every file the config names is a pinned file, so a ready model folder is a loadable one.
    const named = [...Object.values(config.modelConfig.transducer), config.modelConfig.tokens].map((p) => path.basename(p));
    expect(named.sort()).toEqual(VOICE_MODEL.files.map((f) => f.name).sort());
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

const urlFileBody = "not from hugging face";
const urlModel: VoiceModel = {
  id: "url-model",
  files: [
    {
      name: "thing.bin",
      bytes: urlFileBody.length,
      sha256: sha(urlFileBody),
      url: "https://storage.googleapis.com/some-bucket/some/path/thing.bin?generation=123",
    },
  ],
};

describe("fileUrl", () => {
  it("uses a file's own url when it has one, else the Hugging Face formula", () => {
    expect(fileUrl(urlModel, urlModel.files[0]!)).toBe(urlModel.files[0]!.url);
    expect(fileUrl(model, model.files[0]!)).toBe(`https://huggingface.co/${model.repo}/resolve/${model.revision}/${model.files[0]!.name}`);
  });
});

describe("downloadModel with a pinned url file", () => {
  it("fetches a url-file model from exactly its url, not the Hugging Face formula", async () => {
    const dir = tmpDir();
    const asked: string[] = [];
    const fetchFn = (async (url: string | URL | Request) => {
      asked.push(String(url));
      return new Response(urlFileBody);
    }) as typeof fetch;
    await downloadModel(dir, fetchFn, () => {}, urlModel);
    expect(asked).toEqual([urlModel.files[0]!.url]);
    expect(modelReady(dir, urlModel)).toBe(true);
  });

  it("rejects a url-file whose bytes don't match its hash and leaves nothing behind", async () => {
    const dir = tmpDir();
    const fetchFn = (async () => new Response("tampered bytes")) as typeof fetch;
    await expect(downloadModel(dir, fetchFn, () => {}, urlModel)).rejects.toThrow(/thing\.bin/);
    expect(modelReady(dir, urlModel)).toBe(false);
    expect(existsSync(path.join(dir, "thing.bin"))).toBe(false);
    expect(readdirSync(dir).filter((f) => f.endsWith(".part"))).toEqual([]);
  });
});
