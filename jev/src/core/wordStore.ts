import { existsSync, readFileSync } from "node:fs";
import type { Logger } from "./log";
import type { LearnedWords } from "./relatedWords";

/** Keeps only well-formed entries, so a hand-edited file cannot break matching. */
function sanitise(raw: unknown): LearnedWords {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw).filter((kv): kv is [string, string[]] => Array.isArray(kv[1]) && kv[1].every((h) => typeof h === "string")),
  );
}

/** Related words learned from picks by the old launcher, in `words.json` beside `memory.json`: read only. */
export class WordStore {
  private constructor(private readonly data: LearnedWords) {}

  static load(file: string, log: Logger): WordStore {
    if (!existsSync(file)) return new WordStore({});
    try {
      return new WordStore(sanitise(JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""))));
    } catch (err) {
      log.error("words_invalid", { file, error: String(err) });
      return new WordStore({});
    }
  }

  get words(): LearnedWords {
    return this.data;
  }
}
