import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { SAMPLE_RATE } from "./voice";

export interface ModelFile {
  name: string;
  bytes: number;
  sha256: string;
  /** An absolute, fully pinned URL to fetch this file from instead of the Hugging Face formula (e.g. Google Storage). */
  url?: string;
}

export interface VoiceModel {
  id: string;
  /** Hugging Face repo that hosts the files one by one (no archive to unpack). Omit only when every file carries its own `url`. */
  repo?: string;
  /** A commit, so the files can never change under us. Omit only when every file carries its own `url`. */
  revision?: string;
  files: ModelFile[];
}

/** The one URL a file is ever downloaded from: its own pin, or the model's Hugging Face location. Shared by
 * `downloadModel` and `pinnedModelUrl` so the two can never disagree about what's allowed. */
export function fileUrl(model: VoiceModel, f: ModelFile): string {
  if (f.url) return f.url;
  if (!model.repo || !model.revision) {
    throw new Error(`${model.id}: ${f.name} has no url and the model has no Hugging Face repo/revision to fall back to`);
  }
  return `https://huggingface.co/${model.repo}/resolve/${model.revision}/${f.name}`;
}

/**
 * Parakeet TDT 0.6B v2 (English, int8; CC-BY-4.0, NVIDIA) packaged for sherpa-onnx. Replaced Moonshine tiny on
 * 2026-11-12 after both were run on Andrei's own 46 recordings: 38/40 commands understood against 30/40, and a fifth
 * of the word errors (spec 2026-11-10-speech-accuracy-and-open-anything-design.md). It punctuates, like Moonshine.
 */
export const VOICE_MODEL: VoiceModel = {
  id: "parakeet-tdt-0.6b-v2-int8",
  repo: "csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8",
  revision: "84b478d541cdbf0c296a7ab5f1e20a6f8f998114",
  files: [
    { name: "encoder.int8.onnx", bytes: 652_282_309, sha256: "92a10bd9c23936ea0566c29f963bc57c2a5df4261b6a8921c39abea66557ca8b" },
    { name: "decoder.int8.onnx", bytes: 7_257_753, sha256: "4d097bae3bac5c96018d5293ba39f1b657296102b142affda40378f38b020f41" },
    { name: "joiner.int8.onnx", bytes: 1_739_080, sha256: "77a29f3e5ac7d37074e0af465391b80f314015d5b97f0f90c6c7767f1d56f428" },
    { name: "tokens.txt", bytes: 9_384, sha256: "ec182b70dd42113aff6c5372c75cac58c952443eb22322f57bbd7f53977d497d" },
  ],
};

/** Parakeet's feature size, as sherpa-onnx's own examples configure it. */
const FEATURE_DIM = 80;
/** Two threads decode a command in ~180 ms (p95 ~360 ms) on Andrei's PC without hogging the CPU. */
const THREADS = 2;

/**
 * The sherpa-onnx settings that load VOICE_MODEL from `dir`. Greedy decoding and no hotwords: in sherpa-onnx 1.13.8
 * hotwords do not encode correctly for this model.
 */
export function recogniserConfig(dir: string): unknown {
  const file = (name: string) => path.join(dir, name);
  return {
    featConfig: { sampleRate: SAMPLE_RATE, featureDim: FEATURE_DIM },
    modelConfig: {
      transducer: { encoder: file("encoder.int8.onnx"), decoder: file("decoder.int8.onnx"), joiner: file("joiner.int8.onnx") },
      tokens: file("tokens.txt"),
      modelType: "nemo_transducer",
      numThreads: THREADS,
      provider: "cpu",
      debug: 0,
    },
    decodingMethod: "greedy_search",
  };
}

export const modelBytes = (model: VoiceModel = VOICE_MODEL): number => model.files.reduce((sum, f) => sum + f.bytes, 0);

export function voiceModelDir(appData: string, model: VoiceModel = VOICE_MODEL): string {
  return path.join(appData, "voice", model.id);
}

const fileReady = (dir: string, f: ModelFile): boolean => {
  try {
    return statSync(path.join(dir, f.name)).size === f.bytes;
  } catch {
    return false;
  }
};

/** Every file present at its expected size; hashes are checked once, when downloading. */
export function modelReady(dir: string, model: VoiceModel = VOICE_MODEL): boolean {
  return model.files.every((f) => fileReady(dir, f));
}

/** A connection that sends nothing for this long (Wi-Fi drop, sleep) is abandoned so a retry can start. */
const STALL_MS = 30_000;
/** Progress stays below 1 until the last file is verified, so "done" is only ever said once it is. */
const STREAMING_MAX_FRACTION = 0.99;

/** Downloads missing files one by one; each is hashed while streaming and kept only if it matches. */
export async function downloadModel(
  dir: string,
  fetchFn: typeof fetch,
  onProgress: (fraction: number) => void,
  model: VoiceModel = VOICE_MODEL,
  stallMs: number = STALL_MS,
): Promise<void> {
  mkdirSync(dir, { recursive: true });
  const total = modelBytes(model);
  let done = 0;
  for (const f of model.files) {
    if (fileReady(dir, f)) {
      done += f.bytes;
      continue;
    }
    const part = path.join(dir, `${f.name}.part`);
    const controller = new AbortController();
    let stall: ReturnType<typeof setTimeout> | undefined;
    const armStall = (): void => {
      clearTimeout(stall);
      stall = setTimeout(() => controller.abort(new Error(`Download of ${f.name} stalled`)), stallMs);
    };
    const hash = createHash("sha256");
    let bytes = 0;
    try {
      armStall();
      const url = fileUrl(model, f);
      const res = await fetchFn(url, { signal: controller.signal });
      if (!res.ok || !res.body) throw new Error(`Downloading ${f.name} failed: HTTP ${res.status}`);
      const meter = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          armStall();
          hash.update(chunk);
          bytes += chunk.length;
          onProgress(Math.min((done + Math.min(bytes, f.bytes)) / total, STREAMING_MAX_FRACTION));
          callback(null, chunk);
        },
      });
      // pipeline handles back-pressure and turns a write error (disk full, file locked) into a rejection.
      await pipeline(Readable.fromWeb(res.body as WebReadableStream<Uint8Array>), meter, createWriteStream(part), { signal: controller.signal });
      if (bytes !== f.bytes || hash.digest("hex") !== f.sha256) throw new Error(`${f.name} did not match its published checksum`);
      renameSync(part, path.join(dir, f.name));
    } catch (err) {
      rmSync(part, { recursive: true, force: true });
      throw controller.signal.aborted ? controller.signal.reason : err;
    } finally {
      clearTimeout(stall);
    }
    done += f.bytes;
  }
  onProgress(1);
}

/** Deletes files that are the right size but the wrong bytes; returns their names. Used when the model will not load. */
export async function removeCorruptFiles(dir: string, model: VoiceModel = VOICE_MODEL): Promise<string[]> {
  const removed: string[] = [];
  for (const f of model.files) {
    const file = path.join(dir, f.name);
    if (!existsSync(file)) continue;
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
    if (hash.digest("hex") === f.sha256) continue;
    rmSync(file, { force: true });
    removed.push(f.name);
  }
  return removed;
}
