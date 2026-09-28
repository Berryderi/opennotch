import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Choice } from "../src/core/judge";
import { choiceText, type Embedder, LocalJudge, namedProfile, sectionOf, VectorCache, withoutProfile } from "../src/core/localJudge";

const DIMS = 256;
/** Bag of words: texts sharing words point the same way, so tests can reason about similarity. */
function fakeEmbedder(calls: string[] = []): Embedder {
  return {
    async embed(texts) {
      calls.push(...texts);
      return texts.map((t) => {
        const v = new Float32Array(DIMS);
        for (const w of t.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
          let h = 0;
          for (const ch of w) h = (h * 31 + ch.charCodeAt(0)) % DIMS;
          v[h]! += 1;
        }
        return v;
      });
    },
  };
}

/** Fixed meanings per text; `__item` is the typed item's. */
function tableEmbedder(table: Record<string, number[]>, item: string): Embedder {
  return {
    async embed(texts) {
      return texts.map((t) => Float32Array.from(table[t === item ? "__item" : t] ?? [0, 0, 0]));
    },
  };
}

const choices = (...labels: string[]): Choice[] => labels.map((label) => ({ label, description: null }));
const judgeWith = (embedder: Embedder = fakeEmbedder()) => new LocalJudge(async () => embedder);
const PROFILES = ["school (mvsb.ca)", "lee", "mango", "mango 2 (mango)"];

describe("choiceText", () => {
  it("says what an entry is without the kind prefix", () => {
    expect(choiceText({ label: "Website: Gmail", description: null })).toBe("Gmail · website");
    expect(choiceText({ label: "Chrome – lee", description: null })).toBe("lee · chrome profile");
    expect(choiceText({ label: "Page: Homepage - X", description: "A web page on x.com" })).toBe("Homepage - X · A web page on x.com");
  });
});

describe("namedProfile", () => {
  it("finds the longest profile nickname said as whole words", () => {
    expect(namedProfile("gmail on my school account", PROFILES)).toEqual({ label: "school (mvsb.ca)", phrase: "school" });
    expect(namedProfile("chrome mango 2", PROFILES)).toEqual({ label: "mango 2 (mango)", phrase: "mango 2" });
    expect(namedProfile("mvsb.ca mail", PROFILES)).toEqual({ label: "school (mvsb.ca)", phrase: "mvsb.ca" });
    expect(namedProfile("schoolwork", PROFILES)).toBeNull();
  });

  it("drops the profile words from the item", () => {
    expect(withoutProfile("gmail on my school account", "school")).toBe("gmail");
    expect(withoutProfile("school chrome", "school")).toBe("");
  });
});

describe("sectionOf", () => {
  it("splits a page title into the page and the section it belongs to", () => {
    expect(sectionOf("Page: Homepage - COURSE-CHARLIE-English-Harper")).toEqual({ page: "Homepage", section: "COURSE-CHARLIE-English-Harper" });
    expect(sectionOf("Page: Homepage - Work Placement - Smith")).toEqual({ page: "Homepage", section: "Work Placement - Smith" });
    expect(sectionOf("Page: YouTube")).toBeNull();
    expect(sectionOf("Website: Gmail")).toBeNull();
  });
});

describe("LocalJudge", () => {
  it("ranks the entry that shares the most meaning first and is sure of an exact name", async () => {
    const [r] = (await judgeWith().judge("discord", [{ item: "discord", choices: choices("Steam", "Discord", "Spotify") }], [])).items;
    expect(r!.ranked[0]!.label).toBe("Discord");
    expect(r!.matched).toBe(true);
    expect(r!.confidence).toBe(1);
  });

  it("offers, unsure, what the item names once one unknown word is left out, so a pick can teach that word", async () => {
    // Seen on the laptop: "english brightspace" found nothing, so "brightspace" could never be learned.
    const eng = "Page: Homepage - COURSE-CHARLIE-English-Harper";
    const [r] = (await judgeWith().judge("english brightspace", [{ item: "english brightspace", choices: choices("Discord", eng) }], [])).items;
    expect(r!.matched).toBe(true);
    expect(r!.ranked[0]!.label).toBe(eng);
    expect(r!.confidence).toBeLessThan(0.9);
  });

  it("puts first, when retrying, an entry spelled like what is left, not one that only means the whole item", async () => {
    const eng = "Page: Homepage - COURSE-CHARLIE-English-Harper";
    // "english" means Portal exactly; the whole item means it only half, so the item alone matches nothing.
    const table = { __item: [1, 1, 0], english: [1, 0, 0], Portal: [1, 0, 0], "Homepage - COURSE-CHARLIE-English-Harper": [0, 0, 1] };
    const judge = judgeWith(tableEmbedder(table, "english brightspace"));
    const [r] = (await judge.judge("english brightspace", [{ item: "english brightspace", choices: choices("Page: Portal", eng) }], [])).items;
    expect(r!.matched).toBe(true);
    expect(r!.ranked[0]!.label).toBe(eng);
  });

  it("only ranks a learned site's pages: it leaves no word out there", async () => {
    const eng = "Page: Homepage - COURSE-CHARLIE-English-Harper";
    const [r] = (await judgeWith().judge("english brightspace", [{ item: "english brightspace", choices: choices("Discord", eng), narrowed: true }], [])).items;
    expect(r!.matched).toBe(false);
  });

  it("never leaves out a word that names something, and never matches the rest as an abbreviation", async () => {
    const both = choices("Page: Course Calendar - COURSE-CHARLIE", "Page: Homepage - COURSE-BRAVO-Basics of Business");
    // "course" and "business" both name a page, so neither is left out.
    const [r] = (await judgeWith().judge("my business course", [{ item: "my business course", choices: both }], [])).items;
    expect(r!.matched).toBe(false);
    const [abbr] = (await judgeWith().judge("tgt ltphw", [{ item: "tgt ltphw", choices: choices("TradingView - Track The Markets") }], [])).items;
    expect(abbr!.matched).toBe(false);
  });

  it("still finds nothing when no word of the item names anything", async () => {
    const [r] = (await judgeWith().judge("qzxv bnmwk", [{ item: "qzxv bnmwk", choices: choices("Discord", "Steam") }], [])).items;
    expect(r!.matched).toBe(false);
  });

  it("finds nothing for nonsense", async () => {
    const [r] = (await judgeWith().judge("asdfqwerty", [{ item: "asdfqwerty", choices: choices("Steam", "Discord") }], [])).items;
    expect(r!.matched).toBe(false);
    expect(r!.confidence).toBeLessThan(0.9);
  });

  it("finds nothing when the best entry shares no spelling and only a weak meaning", async () => {
    // cos([1, 0.9], [1, 0]) ≈ 0.74: the level random letters reach against real names with this model.
    const weak = tableEmbedder({ [choiceText({ label: "Word", description: null })]: [1, 0], __item: [1, 0.9] }, "qzxv");
    const [r] = (await judgeWith(weak).judge("qzxv", [{ item: "qzxv", choices: choices("Word") }], [])).items;
    expect(r!.matched).toBe(false);
  });

  it("matches on meaning alone when the meaning is strong", async () => {
    // cos([1, 0.5], [1, 0]) ≈ 0.89, like "vs code" → Visual Studio Code.
    const strong = tableEmbedder({ [choiceText({ label: "Word", description: null })]: [1, 0], __item: [1, 0.5] }, "qzxv");
    const [r] = (await judgeWith(strong).judge("qzxv", [{ item: "qzxv", choices: choices("Word") }], [])).items;
    expect(r!.matched).toBe(true);
  });

  it("names the profile and matches the rest of the item", async () => {
    const c = choices("Website: Gmail", "Website: Google Classroom", "Chrome – school (mvsb.ca)");
    const [r] = (await judgeWith().judge("gmail on school", [{ item: "gmail on school", choices: c }], PROFILES)).items;
    expect(r!.ranked[0]!.label).toBe("Website: Gmail");
    expect(r!.profile).toEqual({ label: "school (mvsb.ca)", confidence: 1 });
  });

  // Meaning is set per text here, so each case says exactly what the model "understood".
  const ENG = "COURSE-CHARLIE-English-Harper";
  const calendar: Choice = { label: `Page: Course Calendar - ${ENG}`, description: null };
  const home: Choice = { label: `Page: Homepage - ${ENG}`, description: null };
  const meanings = (item: number[]): Record<string, number[]> => ({
    [choiceText(calendar)]: [0.6, 0.8, 0],
    [choiceText(home)]: [0.3, 0.3, 0.9],
    "Course Calendar": [0, 1, 0],
    Homepage: [0, 0, 1],
    [ENG]: [1, 0, 0],
    __item: item,
  });

  it("opens a section's homepage when the item names the section, not a page", async () => {
    const [r] = (await judgeWith(tableEmbedder(meanings([1, 0.2, 0]), "zz")).judge("zz", [{ item: "zz", choices: [calendar, home] }], [])).items;
    expect(r!.ranked[0]!.label).toBe(home.label);
  });

  it("keeps the named page when the item names it", async () => {
    const [r] = (await judgeWith(tableEmbedder(meanings([0.2, 1, 0]), "zz")).judge("zz", [{ item: "zz", choices: [calendar, home] }], [])).items;
    expect(r!.ranked[0]!.label).toBe(calendar.label);
  });

  it("falls back to the section's most-visited page (listed first) when none is a homepage", async () => {
    const weekly: Choice = { label: `Page: Weekly Log - ${ENG}`, description: null };
    const table = { ...meanings([1, 0.2, 0]), [choiceText(weekly)]: [0.3, 0.3, 0.9], "Weekly Log": [0, 0, 1] };
    const [r] = (await judgeWith(tableEmbedder(table, "zz")).judge("zz", [{ item: "zz", choices: [weekly, calendar] }], [])).items;
    expect(r!.ranked[0]!.label).toBe(weekly.label);
  });

  it("embeds each label once across requests", async () => {
    const calls: string[] = [];
    const judge = judgeWith(fakeEmbedder(calls));
    const c = choices("Steam", "Discord");
    await judge.judge("steam", [{ item: "steam", choices: c }], []);
    await judge.judge("discord", [{ item: "discord", choices: c }], []);
    expect(calls.filter((t) => t === choiceText(c[0]!))).toHaveLength(1);
  });

  it("warms up by embedding and saving every label before the first request", async () => {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), "jl-warm-")), "vectors.json");
    const calls: string[] = [];
    const c = choices("Steam", "Discord");
    await new LocalJudge(async () => fakeEmbedder(calls), VectorCache.load(file)).warm(c);
    expect(calls).toEqual(c.map(choiceText));
    expect(VectorCache.load(file).get(choiceText(c[0]!))).toBeDefined();
  });

  it("does not make a request wait while the start-up warm-up downloads and embeds", async () => {
    let finish: (e: Embedder) => void = () => {};
    const judge = new LocalJudge(() => new Promise<Embedder>((resolve) => (finish = resolve)));
    const warming = judge.warm(choices("Steam"));
    await expect(judge.judge("steam", [{ item: "steam", choices: choices("Steam") }], [])).rejects.toThrow(/not ready/);
    finish(fakeEmbedder());
    await warming;
    expect((await judge.judge("steam", [{ item: "steam", choices: choices("Steam") }], [])).items[0]!.ranked[0]!.label).toBe("Steam");
  });

  it("after a failed warm-up, a request starts another in the background and does not wait for it", async () => {
    let loads = 0;
    let finish: (e: Embedder) => void = () => {};
    let now = 0;
    const judge = new LocalJudge(
      () => {
        loads++;
        return loads === 1 ? Promise.reject(new Error("offline")) : new Promise<Embedder>((resolve) => (finish = resolve));
      },
      undefined,
      undefined,
      () => now,
    );
    await expect(judge.warm(choices("Steam"))).rejects.toThrow("offline");
    now = 61_000;
    await expect(judge.judge("steam", [{ item: "steam", choices: choices("Steam") }], [])).rejects.toThrow(/not ready/);
    expect(loads).toBe(2);
    finish(fakeEmbedder());
  });

  it("after a failed warm-up, waits a minute before trying again, so typing does not retry on every key", async () => {
    let loads = 0;
    let now = 0;
    const judge = new LocalJudge(
      () => {
        loads++;
        return Promise.reject(new Error("offline"));
      },
      undefined,
      undefined,
      () => now,
    );
    await expect(judge.warm(choices("Steam"))).rejects.toThrow("offline");
    const ask = [{ item: "steam", choices: choices("Steam") }];
    for (let i = 0; i < 5; i++) await expect(judge.judge("steam", ask, [])).rejects.toThrow(/not ready/);
    await Promise.resolve();
    expect(loads).toBe(1);
    now = 61_000;
    await expect(judge.judge("steam", ask, [])).rejects.toThrow(/not ready/);
    expect(loads).toBe(2);
  });

  it("saves section and page vectors it embedded for the section rule", async () => {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), "jl-sec-")), "vectors.json");
    const ENG2 = "COURSE-CHARLIE-English-Harper";
    const c = choices(`Page: Course Calendar - ${ENG2}`, `Page: Homepage - ${ENG2}`);
    const cache = VectorCache.load(file);
    const judge = new LocalJudge(async () => fakeEmbedder(), cache);
    await judge.warm(c);
    await judge.judge("english", [{ item: "english", choices: c }], []);
    expect(VectorCache.load(file).get(ENG2)).toBeDefined();
  });

  it("loads the model once across requests", async () => {
    let loads = 0;
    const judge = new LocalJudge(async () => {
      loads++;
      return fakeEmbedder();
    });
    const c = choices("Steam");
    await Promise.all([judge.judge("steam", [{ item: "steam", choices: c }], []), judge.judge("steam", [{ item: "steam", choices: c }], [])]);
    await judge.judge("steam", [{ item: "steam", choices: c }], []);
    expect(loads).toBe(1);
  });

  it("tries loading again on the next request after a failure", async () => {
    let loads = 0;
    const judge = new LocalJudge(async () => {
      loads++;
      if (loads === 1) throw new Error("model missing");
      return fakeEmbedder();
    });
    const ask = [{ item: "steam", choices: choices("Steam") }];
    await expect(judge.judge("steam", ask, [])).rejects.toThrow("model missing");
    expect((await judge.judge("steam", ask, [])).items[0]!.ranked[0]!.label).toBe("Steam");
  });

  it("fails the request when the model cannot load, so the resolver falls back", async () => {
    const judge = new LocalJudge(async () => {
      throw new Error("model missing");
    });
    await expect(judge.judge("steam", [{ item: "steam", choices: choices("Steam") }], [])).rejects.toThrow("model missing");
  });
});

describe("VectorCache", () => {
  it("keeps vectors across restarts and forgets labels no longer asked for", async () => {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), "jl-vec-")), "vectors.json");
    const first = VectorCache.load(file);
    first.set("a", Float32Array.from([1, 0]));
    first.set("b", Float32Array.from([0, 1]));
    first.save(["a"]);
    const second = VectorCache.load(file);
    expect(Array.from(second.get("a") ?? [])).toEqual([1, 0]);
    expect(second.get("b")).toBeUndefined();
  });

  it("starts empty when the file is missing or damaged", () => {
    expect(VectorCache.load(path.join(os.tmpdir(), "no-such-dir", "v.json")).get("a")).toBeUndefined();
  });
});
