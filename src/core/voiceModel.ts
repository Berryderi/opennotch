import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";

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
 * Moonshine tiny (English, int8; MIT, Useful Sensors) packaged for sherpa-onnx. Chosen in the spike
 * (spec §2): fewest word errors and fastest of the four tried, and it punctuates.
 */
export const VOICE_MODEL: VoiceModel = {
  id: "moonshine-tiny-en-int8",
  repo: "csukuangfj/sherpa-onnx-moonshine-tiny-en-int8",
  revision: "bf2b762c076d8ea61e2af0b3851c9564fb77552e",
  files: [
    { name: "preprocess.onnx", bytes: 6_800_738, sha256: "f33addce61a143460fe753b5ee5b7db255e5140b5b779c065b94f6c83ff0bf4e" },
    { name: "encode.int8.onnx", bytes: 18_249_187, sha256: "8774dfba578de027ec6595c2c654a0836434489bc963a0db124a7f181f571acb" },
    { name: "uncached_decode.int8.onnx", bytes: 53_216_096, sha256: "216737000dd5881a17aa043f6bbd286add33e4c3b0ae257153e2ec15438bdc41" },
    { name: "cached_decode.int8.onnx", bytes: 45_264_830, sha256: "2aff28bba6a03d8dcf5c9feac45462629bae37317442299f28115ad09da773f6" },
    { name: "tokens.txt", bytes: 436_688, sha256: "1165c2aeb9f72f457a83be2d459a09054f27490acd9b41bd43794dfd25e296ea" },
  ],
};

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
