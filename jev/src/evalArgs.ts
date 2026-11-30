import os from "node:os";
import path from "node:path";
import { findProfileDir } from "./core/catalog/chrome";
import type { ChromeProfile } from "./core/types";

export const JUDGES = ["fuzzy", "local"] as const;
export type JudgeName = (typeof JUDGES)[number];

export interface EvalArgs {
  judge: JudgeName;
  /** Where the eval logs; a temp folder by default, never the launcher's own logs. */
  logs: string;
  model?: string;
  catalog?: string;
  saveCatalog?: string;
  out?: string;
}

export const USAGE =
  "usage: npm run eval -- --judge <fuzzy|local> [--model file.gguf] [--catalog file.json] [--save-catalog file.json] [--out file.json] [--logs dir]\n" +
  "  fuzzy is spelling only; local adds the on-device matching model.";

/** No default judge: every run says which one it measures. */
export function parseEvalArgs(argv: string[]): EvalArgs | { error: string } {
  const value = (name: string): string | undefined => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const judge = value("--judge");
  if (!judge) return { error: `--judge is required\n${USAGE}` };
  if (!(JUDGES as readonly string[]).includes(judge)) return { error: `unknown judge "${judge}": use fuzzy or local\n${USAGE}` };
  return {
    judge: judge as JudgeName,
    logs: value("--logs") ?? path.join(os.tmpdir(), "jev-launcher-eval", "logs"),
    model: value("--model"),
    catalog: value("--catalog"),
    saveCatalog: value("--save-catalog"),
    out: value("--out"),
  };
}

/**
 * A case's profiles ("school", or a folder such as "Profile 5") as this device's profile folders, the
 * way config.json refers to them; null when one is not on this device, so the case is skipped.
 */
export function caseProfileDirs(refs: (string | null)[] | undefined, profiles: ChromeProfile[]): (string | null)[] | null {
  const dirs = (refs ?? []).map((ref) => (ref === null ? null : (findProfileDir(ref, profiles) ?? undefined)));
  return dirs.includes(undefined) ? null : (dirs as (string | null)[]);
}
