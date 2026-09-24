import { readFileSync } from "node:fs";
import path from "node:path";
import { appDataDir } from "./core/config";
import { splitItems } from "./core/text";
import { cleanTranscript, SAMPLE_RATE } from "./core/voice";
import { downloadModel, modelReady, voiceModelDir } from "./core/voiceModel";
import { loadRecogniser, recognise } from "./voice/engine";

/** One recorded phrase and what was said. */
interface VoiceCase {
  file: string;
  text: string;
}

// WAV layout: a 12-byte RIFF header, then chunks of [4-byte id, 4-byte size, body].
const RIFF_HEADER_BYTES = 12;
const CHUNK_HEADER_BYTES = 8;
const CHUNK_ID_BYTES = 4;
// Offsets inside the "fmt " chunk body.
const FMT_AUDIO_FORMAT = 0;
const FMT_CHANNELS = 2;
const FMT_SAMPLE_RATE = 4;
const FMT_BITS_PER_SAMPLE = 14;
const PCM_FORMAT = 1;
const MONO = 1;
const BITS = 16;
const BYTES_PER_SAMPLE = BITS / 8;
const INT16_SCALE = 32768;
const HZ_PER_KHZ = 1000;
const PERCENT = 100;

const out = (line = ""): void => void process.stdout.write(line + "\n");
const pct = (x: number): string => `${(x * PERCENT).toFixed(1)}%`;
function percentile(xs: number[], q: number): number {
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]! : 0;
}

/** 16 kHz mono 16-bit PCM WAV → samples, decoded here as the app's recorder would hand them over. */
function readWav(file: string): Float32Array {
  const b = readFileSync(file);
  let fmtOk = false;
  for (let off = RIFF_HEADER_BYTES; off + CHUNK_HEADER_BYTES <= b.length; ) {
    const id = b.toString("ascii", off, off + CHUNK_ID_BYTES);
    const size = b.readUInt32LE(off + CHUNK_ID_BYTES);
    const body = off + CHUNK_HEADER_BYTES;
    if (id === "fmt ") {
      fmtOk =
        b.readUInt16LE(body + FMT_AUDIO_FORMAT) === PCM_FORMAT &&
        b.readUInt16LE(body + FMT_CHANNELS) === MONO &&
        b.readUInt32LE(body + FMT_SAMPLE_RATE) === SAMPLE_RATE &&
        b.readUInt16LE(body + FMT_BITS_PER_SAMPLE) === BITS;
    } else if (id === "data") {
      if (!fmtOk) break;
      const samples = new Float32Array(Math.floor(size / BYTES_PER_SAMPLE));
      for (let i = 0; i < samples.length; i++) samples[i] = b.readInt16LE(body + BYTES_PER_SAMPLE * i) / INT16_SCALE;
      return samples;
    }
    off = body + size + (size % 2); // Chunks are padded to an even length.
  }
  throw new Error(`${path.basename(file)}: expected ${SAMPLE_RATE / HZ_PER_KHZ} kHz mono 16-bit PCM`);
}

const words = (s: string): string[] => s.toLowerCase().replace(/[^a-z0-9' ]/g, " ").split(/\s+/).filter(Boolean);

/** Word-level edit distance. */
function wordErrors(ref: string[], hyp: string[]): number {
  let prev = Array.from({ length: hyp.length + 1 }, (_, j) => j);
  for (let i = 1; i <= ref.length; i++) {
    const row = [i];
    for (let j = 1; j <= hyp.length; j++) row[j] = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (ref[i - 1] === hyp[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[hyp.length]!;
}

async function main(): Promise<number> {
  const dir = process.argv[2] ?? path.join(appDataDir(), "voice-samples");
  const cases = JSON.parse(readFileSync(path.join(dir, "cases.json"), "utf8").replace(/^﻿/, "")) as VoiceCase[];
  const modelDir = voiceModelDir(appDataDir());
  if (!modelReady(modelDir)) {
    out(`Downloading the voice model to ${modelDir} …`);
    await downloadModel(modelDir, fetch, () => {});
  }
  const loadStart = performance.now();
  const recogniser = await loadRecogniser(modelDir);
  out(`Model loaded in ${Math.round(performance.now() - loadStart)} ms · ${cases.length} phrases from ${dir}`);

  let errors = 0;
  let refWords = 0;
  let splitAgree = 0;
  const latencies: number[] = [];
  for (const c of cases) {
    const samples = readWav(path.join(dir, c.file));
    const t = performance.now();
    const heard = cleanTranscript(await recognise(recogniser, samples));
    latencies.push(performance.now() - t);
    const e = wordErrors(words(c.text), words(heard));
    errors += e;
    refWords += words(c.text).length;
    const itemsOk = splitItems(heard).length === splitItems(c.text).length;
    if (itemsOk) splitAgree++;
    if (e > 0 || !itemsOk) out(`MISS  ${c.file}: said "${c.text}" → heard "${heard}"${itemsOk ? "" : " (item count differs)"}`);
  }
  out();
  out(`Word error rate      ${pct(errors / refWords)}`);
  out(`Same item count      ${splitAgree}/${cases.length}`);
  out(`Recognition p50/p95  ${Math.round(percentile(latencies, 0.5))} / ${Math.round(percentile(latencies, 0.95))} ms`);
  return 0;
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    out(`eval:voice failed: ${String(err)}`);
    process.exit(1);
  },
);
