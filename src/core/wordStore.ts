import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Logger } from "./log";
import type { LearnedWords } from "./relatedWords";

/** Keeps only well-formed entries, so a hand-edited file cannot break matching. */
function sanitise(raw: unknown): LearnedWords {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw).filter((kv): kv is [string, string[]] => Array.isArray(kv[1]) && kv[1].every((h) => typeof h === "string")),
  );
}

/** Related words learned from picks, in `words.json` beside `memory.json`. */
export class WordStore {
  private constructor(
    private readonly file: string,
    private data: LearnedWords,
    private readonly log: Logger,
  ) {}

  static load(file: string, log: Logger): WordStore {
    if (!existsSync(file)) return new WordStore(file, {}, log);
    try {
      return new WordStore(file, sanitise(JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""))), log);
    } catch (err) {
      log.error("words_invalid", { file, error: String(err) });
      return new WordStore(file, {}, log);
    }
  }

  get words(): LearnedWords {
    return this.data;
  }

  learn(words: string[], host: string): void {
    const added = words.filter((w) => !(this.data[w] ?? []).includes(host));
    if (added.length === 0) return;
    this.data = { ...this.data, ...Object.fromEntries(added.map((w) => [w, [...(this.data[w] ?? []), host]])) };
    this.log.info("words_learned", { words: added, host });
    this.save();
  }

  forget(words: string[]): void {
    if (!words.some((w) => w in this.data)) return;
    this.data = Object.fromEntries(Object.entries(this.data).filter(([w]) => !words.includes(w)));
    this.save();
  }

  clear(): void {
    this.data = {};
    this.save();
  }

  private save(): void {
    try {
      mkdirSync(path.dirname(this.file), { recursive: true });
      writeFileSync(this.file, JSON.stringify(this.data, null, 2));
    } catch (err) {
      this.log.error("words_save_failed", { file: this.file, error: String(err) });
    }
  }
}
