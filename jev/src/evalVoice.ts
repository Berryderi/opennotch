import { readFileSync } from "node:fs";
import path from "node:path";
import { appDataDir } from "./core/config";
import { splitItems } from "./core/text";
import { cleanTranscript } from "./core/voice";
import { downloadModel, modelReady, voiceModelDir } from "./core/voiceModel";
import { readWav } from "./core/wav";
import { loadRecogniser, recognise } from "./voice/engine";

/** One recorded phrase and what was said. */
interface VoiceCase {
  file: string;
  text: string;
}

const PERCENT = 100;

const out = (line = ""): void => void process.stdout.write(line + "\n");
const pct = (x: number): string => `${(x * PERCENT).toFixed(1)}%`;
function percentile(xs: number[], q: number): number {
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]! : 0;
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
