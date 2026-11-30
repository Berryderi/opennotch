import path from "node:path";
import type { VoiceModel } from "./voiceModel";

/**
 * bge-small-en-v1.5 (MIT, BAAI) as Q8_0 GGUF for llama.cpp. Chosen in the 2026-09-26 eval: the best
 * on-device score (34/45 before the section and initials rules) at ~20–40 ms per request on a CPU.
 * Downloaded with the voice model's pinned, hash-checked downloader.
 */
export const MATCH_MODEL: VoiceModel = {
  id: "bge-small-en-v1.5-q8_0",
  repo: "ggml-org/bge-small-en-v1.5-Q8_0-GGUF",
  revision: "f2068edd9b54f2a369549ccc71f70ed273a2a801",
  files: [{ name: "bge-small-en-v1.5-q8_0.gguf", bytes: 36_685_152, sha256: "f046db1dc724cf4f6f0a0c5917e922823b73eb1d27b8f9a9c2797f7866974804" }],
};

export function matchModelDir(appData: string): string {
  return path.join(appData, "match", MATCH_MODEL.id);
}

export function matchModelFile(appData: string): string {
  return path.join(matchModelDir(appData), MATCH_MODEL.files[0]!.name);
}
