import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { nullLogger, type Logger } from "../src/core/log";
import { MemoryStore, recall } from "../src/core/memory";
import { E, makeIndex } from "./fixtures";

const index = makeIndex();

describe("recall", () => {
  it("finds a remembered correction by normalised phrase", () => {
    const option = recall("Open COD", { cod: [{ entryId: "app:cod" }] }, index);
    expect(option?.label).toBe("Call of Duty");
  });

  it("expands aliases given as labels or ids into a preset", () => {
    expect(recall("gaming", {}, index)?.targets).toEqual([{ entry: E.rocket }, { entry: E.discord }]);
  });

  it("falls through when a remembered entry no longer exists", () => {
    expect(recall("x", { x: [{ entryId: "app:gone" }] }, index)).toBeNull();
  });

  it("returns null for unknown and empty phrases", () => {
    expect(recall("spotify", {}, index)).toBeNull();
    expect(recall("   ", {}, index)).toBeNull();
  });
});

describe("MemoryStore", () => {
  const tmpFile = () => path.join(mkdtempSync(path.join(os.tmpdir(), "jl-mem-")), "memory.json");

  it("remembers, persists, forgets and clears", () => {
    const file = tmpFile();
    const store = MemoryStore.load(file, nullLogger);
    expect(store.remembered).toEqual({});
    store.remember("  COD ", [{ entryId: "app:cod" }]);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ cod: [{ entryId: "app:cod" }] });
    expect(MemoryStore.load(file, nullLogger).remembered).toEqual({ cod: [{ entryId: "app:cod" }] });
    store.forget("cod");
    expect(store.remembered).toEqual({});
    store.remember("x", [{ entryId: "app:claude" }]);
    store.clear();
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({});
  });

  it("starts empty and logs when the file is corrupt", () => {
    const file = tmpFile();
    writeFileSync(file, "{ nope");
    const events: string[] = [];
    const log: Logger = { ...nullLogger, error: (e) => events.push(e) };
    expect(MemoryStore.load(file, log).remembered).toEqual({});
    expect(events).toEqual(["memory_invalid"]);
  });
});
