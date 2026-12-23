import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { nullLogger } from "../src/core/log";
import { learnedIn, onSites } from "../src/core/relatedWords";
import { WordStore } from "../src/core/wordStore";
import { E } from "./fixtures";

describe("learnedIn", () => {
  const learned = { brightspace: ["mvsb.learn-example.ca"], classroom: ["classroom.google.com"] };

  it("finds learned words as whole words only", () => {
    expect(learnedIn("english brightspace", learned)).toEqual([{ word: "brightspace", hosts: ["mvsb.learn-example.ca"] }]);
    expect(learnedIn("brightspaces", learned)).toEqual([]);
    expect(learnedIn("Brightspace, please", learned)).toEqual([{ word: "brightspace", hosts: ["mvsb.learn-example.ca"] }]);
  });

  it("returns every learned word in the phrase", () => {
    expect(learnedIn("brightspace or classroom", learned).map((l) => l.word)).toEqual(["brightspace", "classroom"]);
  });
});

describe("onSites", () => {
  it("keeps pages with a source on one of the hosts, and nothing else", () => {
    const entries = [E.qrs, E.mapleton, E.gmail, E.discord];
    expect(onSites(entries, ["mvsb.learn-example.ca"]).map((e) => e.id)).toEqual([E.qrs.id, E.mapleton.id]);
    expect(onSites(entries, ["classroom.google.com"])).toEqual([]);
  });
});

describe("WordStore", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "jev-words-test-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("starts empty when the file is missing or not valid", () => {
    expect(WordStore.load(path.join(dir, "missing.json"), nullLogger).words).toEqual({});
    const bad = path.join(dir, "bad.json");
    writeFileSync(bad, "{ not json");
    expect(WordStore.load(bad, nullLogger).words).toEqual({});
    writeFileSync(bad, JSON.stringify({ brightspace: "not a list", ok: ["a.com"] }));
    expect(WordStore.load(bad, nullLogger).words).toEqual({ ok: ["a.com"] });
  });
});
