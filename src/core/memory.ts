import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { CatalogIndex } from "./catalogIndex";
import type { Logger } from "./log";
import { normalise } from "./text";
import type { Option, WireTarget } from "./types";

/** Normalised phrase → what it opens. */
export type Remembered = Record<string, WireTarget[]>;

function aliasTargets(aliases: Record<string, string[]>, key: string): WireTarget[] | undefined {
  for (const [phrase, values] of Object.entries(aliases)) {
    if (normalise(phrase) === key) return values.map((entryId) => ({ entryId }));
  }
  return undefined;
}

export function recall(item: string, remembered: Remembered, index: CatalogIndex): Option | null {
  const key = normalise(item);
  if (!key) return null;
  const stored = remembered[key] ?? aliasTargets(index.catalog.aliases, key);
  if (!stored || stored.length === 0) return null;
  const targets = index.fromWire(stored);
  // A remembered app that has been uninstalled falls through to the judge instead of opening part of a preset.
  return targets.length === stored.length ? index.option(targets) : null;
}

export class MemoryStore {
  private constructor(
    private readonly file: string,
    private data: Remembered,
    private readonly log: Logger,
  ) {}

  static load(file: string, log: Logger): MemoryStore {
    if (!existsSync(file)) return new MemoryStore(file, {}, log);
    try {
      return new MemoryStore(file, JSON.parse(readFileSync(file, "utf8").replace(/^﻿/, "")) as Remembered, log);
    } catch (err) {
      log.error("memory_invalid", { file, error: String(err) });
      return new MemoryStore(file, {}, log);
    }
  }

  get remembered(): Remembered {
    return this.data;
  }

  remember(item: string, targets: WireTarget[]): void {
    const key = normalise(item);
    if (!key || targets.length === 0) return;
    this.data = { ...this.data, [key]: targets };
    this.save();
  }

  forget(item: string): void {
    const { [normalise(item)]: _dropped, ...rest } = this.data;
    this.data = rest;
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
      this.log.error("memory_save_failed", { file: this.file, error: String(err) });
    }
  }
}
