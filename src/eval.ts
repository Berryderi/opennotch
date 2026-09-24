import { readFileSync } from "node:fs";
import path from "node:path";
import { PRICE_PER_INPUT_TOKEN_USD } from "./core/budget";
import { buildCatalog } from "./core/catalog";
import { findBrowser } from "./core/catalog/chrome";
import { currentPlatform } from "./core/platform";
import { CatalogIndex } from "./core/catalogIndex";
import { appDataDir, loadConfig } from "./core/config";
import { createJudge, JEV_MODEL } from "./core/jev";
import { createLogger } from "./core/log";
import type { LearnedWords } from "./core/relatedWords";
import { GREEN_THRESHOLD, Resolver } from "./core/resolver";
import { NONE } from "./core/types";

interface EvalCase {
  input: string;
  expect: string[];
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

async function main(): Promise<number> {
  const dataDir = appDataDir();
  const log = createLogger(path.join(dataDir, "logs"));
  const judge = createJudge(process.env.TYPESAFE_API_KEY);
  if (!judge) {
    out("TYPESAFE_API_KEY is not set; the eval needs live Jev.");
    return 2;
  }
  const { config } = loadConfig(dataDir, log);
  const index = new CatalogIndex(await buildCatalog(config, log, await findBrowser(currentPlatform())));
  const cases = JSON.parse(readFileSync(path.join(__dirname, "..", "eval", "cases.json"), "utf8")) as EvalCase[];
  // The cases name apps on one particular device; run only the ones whose apps are installed here.
  const runnable = cases.filter((c) => c.expect.every((l) => l === NONE || index.find(l)));
  if (runnable.length < cases.length) out(`SKIP  ${cases.length - runnable.length} of ${cases.length} cases name apps not installed on this device`);
  if (runnable.length === 0) {
    out("No case applies to this device. Add phrasings for apps installed here to eval/cases.json.");
    return 2;
  }

  // No memory: this measures Jev alone (plus a case's learned words, when it lists some).
  const resolverFor = (c: EvalCase) => new Resolver(index, judge, () => ({}), log, () => c.learned ?? {});
  let total = 0;
  let correct = 0;
  let green = 0;
  let greenCorrect = 0;
  let tokens = 0;
  let judgedItems = 0;
  let offline = 0;
  const latencies: number[] = [];

  for (const c of runnable) {
    const r = await resolverFor(c).resolve(c.input);
    if (r.offline) offline++;
    for (const j of r.jev) {
      latencies.push(j.latencyMs);
      tokens += j.inputTokens;
    }
    if (r.jev.length > 0) judgedItems += r.resolutions.filter((x) => x.source === "jev").length;
    if (r.resolutions.length !== c.expect.length) out(`WARN  "${c.input}" split into ${r.resolutions.length} items, expected ${c.expect.length}`);
    r.resolutions.forEach((res, i) => {
      const want = c.expect[i] ?? NONE;
      const wantProfile = c.profiles?.[i] ?? null;
      const pick = res.options[0]?.targets[0];
      const got = pick?.entry.label ?? NONE;
      const ok = got.toLowerCase() === want.toLowerCase() && (wantProfile === null || pick?.profileDir === wantProfile);
      total++;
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
  out(`model ${JEV_MODEL} · green threshold ${GREEN_THRESHOLD}`);
  out(`accuracy ${correct}/${total} (${pct(correct / total)}) · green precision ${greenCorrect}/${green} (${pct(greenPrecision)}) · asked-first ${total - green}`);
  out(`latency p50 ${percentile(latencies, 0.5)} ms · p95 ${percentile(latencies, 0.95)} ms · ${tokens} input tokens ≈ US$${(tokens * PRICE_PER_INPUT_TOKEN_USD).toFixed(4)} · ~${Math.round(tokens / Math.max(1, judgedItems))} per item`);
  const pass = offline === 0 && greenPrecision >= GREEN_PRECISION_TARGET;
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
