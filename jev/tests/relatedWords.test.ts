import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { nullLogger } from "../src/core/log";
import { learnedIn, learnFromPick, namingWords, onSites, profileWords, wordsToLearn } from "../src/core/relatedWords";
import { WordStore } from "../src/core/wordStore";
import { E } from "./fixtures";

const PROFILES = [
  { dir: "Profile 5", label: "school (mvsb.ca)", aliases: ["profile 5", "mvsb.ca", "school"] },
  { dir: "Profile 14", label: "lee", aliases: ["profile 14", "lee"] },
];

describe("wordsToLearn", () => {
  it("learns the word the page title does not explain", () => {
    expect(wordsToLearn("my business brightspace", "Homepage - COURSE-BRAVO-Global Business Basics-Dalton", new Set())).toEqual(["brightspace"]);
  });

  it("skips filler, profile names, short words, numbers and words the title has", () => {
    const skip = profileWords(PROFILES);
    expect(wordsToLearn("open my applied geometry brightspace on my school account 2026 op", "Homepage - COURSE-ALPHA-Applied Geometry-Carver", skip)).toEqual(["brightspace"]);
  });

  it("does not learn a word that is only the start or a plural of a title word", () => {
    expect(wordsToLearn("geom homepages", "Homepage - Applied Geometry", new Set())).toEqual([]);
  });

  it("does not learn a word that names an app, website, folder or profile, typed short or plural", () => {
    // Seen on the laptop: "docs on school account" taught docs/doc/school → myaccount.google.com.
    const skip = new Set([...profileWords(PROFILES), ...namingWords([E.gmail, E.classroom, E.discord, E.qrs])]);
    expect(wordsToLearn("classroom gmails discord brightspace", "Google Account", skip)).toEqual(["brightspace"]);
    expect(wordsToLearn("class disc", "Google Account", skip)).toEqual([]);
  });

  it("does not learn a one-letter typo of a filler or profile word", () => {
    expect(wordsToLearn("docz on scool acount profle", "School notes - Google Docs", profileWords(PROFILES))).toEqual(["docz"]);
  });

  it("learns nothing twice", () => {
    expect(wordsToLearn("brightspace brightspace", "Homepage", new Set())).toEqual(["brightspace"]);
  });
});

describe("namingWords", () => {
  it("collects the name words of every entry except pages", () => {
    expect([...namingWords([E.gmail, E.classroom, E.cod, E.qrs])].sort()).toEqual(["call", "classroom", "duty", "gmail", "google", "of"]);
  });
});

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

describe("learnFromPick", () => {
  const skip = profileWords(PROFILES);

  it("learns the unexplained words for the host of the page that opened", () => {
    expect(learnFromPick("applied geometry brightspace on school", [{ entry: E.qrs, profileDir: "Profile 5" }], skip)).toEqual({
      words: ["brightspace"],
      host: "mvsb.learn-example.ca",
    });
  });

  it("uses the URL that actually opens: the chosen profile's, else the best-used one", () => {
    const withHost = (url: string) => ({ ...E.mapleton, launch: { type: "page" as const, sources: [{ profileDir: "Profile 5", url: "https://a.example.com/x" }, { profileDir: "Profile 18", url }] } });
    expect(learnFromPick("mapleton portal", [{ entry: withHost("https://b.example.com/y"), profileDir: "Profile 18" }], skip)?.host).toBe("b.example.com");
    expect(learnFromPick("mapleton portal", [{ entry: withHost("https://b.example.com/y"), profileDir: "Profile 14" }], skip)?.host).toBe("a.example.com");
  });

  it("learns nothing from apps, presets, or a phrase the title already explains", () => {
    expect(learnFromPick("discord thing", [{ entry: E.discord }], skip)).toBeNull();
    expect(learnFromPick("both brightspace", [{ entry: E.qrs, profileDir: "Profile 5" }, { entry: E.mapleton, profileDir: "Profile 5" }], skip)).toBeNull();
    expect(learnFromPick("applied geometry", [{ entry: E.qrs, profileDir: "Profile 5" }], skip)).toBeNull();
  });
});

describe("WordStore", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "jev-words-test-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("learns words for a host, keeps each host once, and saves them", () => {
    const file = path.join(dir, "words.json");
    const store = WordStore.load(file, nullLogger);
    store.learn(["brightspace"], "mvsb.learn-example.ca");
    store.learn(["brightspace"], "mvsb.learn-example.ca");
    store.learn(["brightspace"], "creativelearning.brightspace.com");
    expect(store.words).toEqual({ brightspace: ["mvsb.learn-example.ca", "creativelearning.brightspace.com"] });
    expect(WordStore.load(file, nullLogger).words).toEqual(store.words);
  });

  it("forgets the given words and can clear everything", () => {
    const file = path.join(dir, "words.json");
    const store = WordStore.load(file, nullLogger);
    store.learn(["brightspace", "class"], "mvsb.learn-example.ca");
    store.forget(["class"]);
    expect(store.words).toEqual({ brightspace: ["mvsb.learn-example.ca"] });
    store.clear();
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({});
  });

  it("starts empty when the file is missing or not valid", () => {
    expect(WordStore.load(path.join(dir, "missing.json"), nullLogger).words).toEqual({});
    const bad = path.join(dir, "bad.json");
    writeFileSync(bad, "{ not json");
    expect(WordStore.load(bad, nullLogger).words).toEqual({});
    writeFileSync(bad, JSON.stringify({ brightspace: "not a list", ok: ["a.com"] }));
    expect(WordStore.load(bad, nullLogger).words).toEqual({ ok: ["a.com"] });
  });
});
