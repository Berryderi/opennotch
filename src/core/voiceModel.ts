import { createHash } from "node:crypto";
import { createWriteStream, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import path from "node:path";

export interface ModelFile {
  name: string;
  bytes: number;
  sha256: string;
}

export interface VoiceModel {
  id: string;
  /** Hugging Face repo that hosts the files one by one (no archive to unpack). */
  repo: string;
  /** A commit, so the files can never change under us. */
  revision: string;
  files: ModelFile[];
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

/** Downloads missing files one by one; each is hashed while streaming and kept only if it matches. */
export async function downloadModel(
  dir: string,
  fetchFn: typeof fetch,
  onProgress: (fraction: number) => void,
  model: VoiceModel = VOICE_MODEL,
): Promise<void> {
  mkdirSync(dir, { recursive: true });
  const total = modelBytes(model);
  let done = 0;
  for (const f of model.files) {
    if (fileReady(dir, f)) {
      done += f.bytes;
      continue;
    }
    const url = `https://huggingface.co/${model.repo}/resolve/${model.revision}/${f.name}`;
    const res = await fetchFn(url);
    if (!res.ok || !res.body) throw new Error(`Downloading ${f.name} failed: HTTP ${res.status}`);
    const part = path.join(dir, `${f.name}.part`);
    const out = createWriteStream(part);
    const hash = createHash("sha256");
    let bytes = 0;
    try {
      const reader = res.body.getReader();
      for (;;) {
        const { done: end, value } = await reader.read();
        if (end) break;
        hash.update(value);
        bytes += value.length;
        if (!out.write(value)) await new Promise((r) => out.once("drain", r));
        onProgress((done + Math.min(bytes, f.bytes)) / total);
      }
      await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => (err ? reject(err) : resolve())));
      const sha = hash.digest("hex");
      if (bytes !== f.bytes || sha !== f.sha256) throw new Error(`${f.name} did not match its published checksum`);
      renameSync(part, path.join(dir, f.name));
    } catch (err) {
      out.destroy();
      rmSync(part, { force: true });
      throw err;
    }
    done += f.bytes;
  }
  onProgress(1);
}
