import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { buildCatalog } from "./core/catalog";
import { findBrowser } from "./core/catalog/chrome";
import { currentPlatform } from "./core/platform";
import { CatalogIndex } from "./core/catalogIndex";
import { appDataDir, loadConfig } from "./core/config";
import type { Judge } from "./core/judge";
import { loadLlamaEmbedder } from "./core/llamaEmbedder";
import { LocalJudge } from "./core/localJudge";
import { caseProfileDirs, type JudgeName, parseEvalArgs } from "./evalArgs";
import { matchModelFile } from "./core/matchModel";
import { createLogger } from "./core/log";
import type { LearnedWords } from "./core/relatedWords";
import { GREEN_THRESHOLD, Resolver } from "./core/resolver";
import { NONE, type Catalog } from "./core/types";

interface EvalCase {
  input: string;
  expect: string[];
  /** Per item: the profile it must open in, by nickname ("school") or folder; null = any. */
  profiles?: (string | null)[];
  /** Related words already learned for this case, as if picked once before. */
  learned?: LearnedWords;
}

/** Pass bar from spec §9: at least this share of green picks must be right. */
const GREEN_PRECISION_TARGET = 0.9;

const out = (line = ""): void => void process.stdout.write(line + "\n");
const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;
function percentile(xs: number[], q: number): number {
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]! : 0;
}

async function judgeNamed(name: JudgeName, dataDir: string, model: string | undefined): Promise<Judge | null | undefined> {
  if (name === "fuzzy") return null;
  if (name === "local") {
    // `--model <file>`: the GGUF to use; defaults to the app's downloaded one. Vectors stay in memory here.
    const modelPath = model ?? matchModelFile(dataDir);
    return new LocalJudge(() => loadLlamaEmbedder(modelPath));
  }
  return undefined;
}

async function main(): Promise<number> {
  const dataDir = appDataDir();
  const args = parseEvalArgs(process.argv.slice(2));
  if ("error" in args) {
    out(args.error);
    return 2;
  }
  const log = createLogger(args.logs);
  const judgeName = args.judge;
  const loadStarted = performance.now();
  const judge = await judgeNamed(judgeName, dataDir, args.model);
  const loadMs = Math.round(performance.now() - loadStarted);
  if (judge === undefined) {
    out(`No judge "${judgeName}".`);
    return 2;
  }
  const records: { caseIndex: number; input: string; item: string; ok: boolean; confidence: number; status: string; source: string }[] = [];
  // `--catalog <file>`: a saved catalog, so every platform is measured on the same entries.
  const catalogFile = args.catalog;
  const catalog = catalogFile
    ? (JSON.parse(readFileSync(catalogFile, "utf8")) as Catalog)
    : await buildCatalog(loadConfig(dataDir, log).config, log, await findBrowser(currentPlatform()));
  const index = new CatalogIndex(catalog);
  const saveCatalog = args.saveCatalog;
  if (saveCatalog) writeFileSync(saveCatalog, JSON.stringify(catalog));
  const cases = JSON.parse(readFileSync(path.join(__dirname, "..", "eval", "cases.json"), "utf8")) as EvalCase[];
  // The cases name apps and profiles on one particular device; run only the ones this device has.
  const withApps = cases.filter((c) => c.expect.every((l) => l === NONE || index.find(l)));
  if (withApps.length < cases.length) out(`SKIP  ${cases.length - withApps.length} of ${cases.length} cases name apps not installed on this device`);
  const runnable = withApps.flatMap((c) => {
    const profiles = caseProfileDirs(c.profiles, catalog.profiles);
    return profiles ? [{ ...c, profiles, caseIndex: cases.indexOf(c) }] : [];
  });
  if (runnable.length < withApps.length) out(`SKIP  ${withApps.length - runnable.length} more cases name a Chrome profile this device has no nickname or folder for`);
  if (runnable.length === 0) {
    out("No case applies to this device. Add phrasings for apps installed here to eval/cases.json.");
    return 2;
  }

  // No memory: this measures the judge alone (plus a case's learned words, when it lists some).
  const resolverFor = (c: EvalCase) => new Resolver(index, judge, () => ({}), log, () => c.learned ?? {});
  let total = 0;
  let correct = 0;
  let green = 0;
  let greenCorrect = 0;
  let offline = 0;
  const latencies: number[] = [];

  let firstMs = -1;
  for (const c of runnable) {
    const t0 = performance.now();
    const r = await resolverFor(c).resolve(c.input);
    if (firstMs < 0) firstMs = Math.round(performance.now() - t0);
    if (r.offline) offline++;
    for (const j of r.judged) latencies.push(j.latencyMs);
    if (r.resolutions.length !== c.expect.length) out(`WARN  "${c.input}" split into ${r.resolutions.length} items, expected ${c.expect.length}`);
    r.resolutions.forEach((res, i) => {
      const want = c.expect[i] ?? NONE;
      const wantProfile = c.profiles?.[i] ?? null;
      const pick = res.options[0]?.targets[0];
      const got = pick?.entry.label ?? NONE;
      const ok = got.toLowerCase() === want.toLowerCase() && (wantProfile === null || pick?.profileDir === wantProfile);
      total++;
      records.push({ caseIndex: c.caseIndex, input: c.input, item: res.item, ok, confidence: res.confidence, status: res.status, source: res.source });
      if (ok) correct++;
      if (res.status === "green") {
        green++;
        if (ok) greenCorrect++;
      }
      const shownProfile = pick?.profileDir ? ` [${pick.profileDir}]` : "";
      const expected = ok ? "" : `   (expected ${want}${wantProfile ? ` [${wantProfile}]` : ""})`;
      const tag = c.learned ? " [learned]" : "";
      out(`${ok ? "PASS" : "FAIL"}  ${res.status.padEnd(5)} ${res.confidence.toFixed(2)}  "${res.item}"${tag} → ${got}${shownProfile}${expected}`);
    });
  }

  const greenPrecision = green > 0 ? greenCorrect / green : 1;
  out();
  out(`judge ${judgeName} · green threshold ${GREEN_THRESHOLD}`);
  out(`cold start: judge set up ${loadMs} ms + first request ${firstMs} ms (loads the model, embeds the catalog) · rss ${Math.round(process.memoryUsage().rss / 1048576)} MB`);
  const recordsFile = args.out;
  if (recordsFile) writeFileSync(recordsFile, JSON.stringify(records, null, 1));
  out(`accuracy ${correct}/${total} (${pct(correct / total)}) · green precision ${greenCorrect}/${green} (${pct(greenPrecision)}) · asked-first ${total - green}`);
  out(`latency p50 ${percentile(latencies, 0.5)} ms · p95 ${percentile(latencies, 0.95)} ms`);
  const pass = (judge === null || offline === 0) && greenPrecision >= GREEN_PRECISION_TARGET;
  out(pass ? "EVAL PASS" : `EVAL FAIL${offline ? ` (${offline} requests fell back offline)` : ""}`);
  return pass ? 0 : 1;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    process.stderr.write(`eval crashed: ${String(err)}\n`);
    process.exitCode = 1;
  },
);
