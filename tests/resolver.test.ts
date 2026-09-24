import { describe, expect, it } from "vitest";
import { BudgetExceededError } from "../src/core/budget";
import type { ItemJudgement, Judge, JudgeItem, JudgeResult } from "../src/core/jev";
import { nullLogger } from "../src/core/log";
import type { LearnedWords } from "../src/core/relatedWords";
import { Resolver } from "../src/core/resolver";
import { E, makeIndex } from "./fixtures";

const j = (label: string | null, confidence: number, profile: string | null = null, extra: string[] = []): ItemJudgement => ({
  ranked: label ? [{ label, p: confidence }, ...extra.map((l) => ({ label: l, p: 0.01 }))] : [],
  matched: label !== null,
  confidence,
  profile: { label: profile, confidence: 0.9 },
});

class FakeJudge implements Judge {
  calls: string[][] = [];
  constructor(private readonly answers: Record<string, ItemJudgement>) {}
  /** What each item was asked to choose from, by item. */
  options: Record<string, string[]> = {};
  async judge(_input: string, asked: JudgeItem[]): Promise<JudgeResult> {
    const items = asked.map((a) => a.item);
    this.calls.push(items);
    for (const a of asked) this.options[a.item] = a.choices.map((c) => c.label);
    return { items: items.map((i) => this.answers[i] ?? j(null, 0.95)), model: "jev-1.13.0", inputTokens: 100, latencyMs: 5 };
  }
}

const failing: Judge = { judge: async () => { throw new Error("529 overloaded"); } };
const make = (judge: Judge | null, remembered = {}, learned: LearnedWords = {}) => new Resolver(makeIndex(), judge, () => remembered, nullLogger, () => learned);

describe("Resolver", () => {
  it("resolves the goal sentence in one Jev call and marks unsure picks amber", async () => {
    const judge = new FakeJudge({
      "chrome on my school account": j("Chrome – school (mvsb.ca)", 1),
      "rocket league": j("Rocket League", 1),
      claude: j("Claude", 0.83),
    });
    const r = await make(judge).resolve("chrome on my school account, rocket league, and claude");
    expect(judge.calls).toEqual([["chrome on my school account", "rocket league", "claude"]]);
    expect(r.resolutions.map((x) => [x.options[0]?.label, x.status, x.source])).toEqual([
      ["Chrome – school (mvsb.ca)", "green", "jev"],
      ["Rocket League", "green", "jev"],
      ["Claude", "amber", "jev"],
    ]);
    expect(r.offline).toBe(false);
    expect(r.jev).toEqual([{ model: "jev-1.13.0", inputTokens: 100, latencyMs: 5 }]);
  });

  it("answers remembered phrases locally and only asks Jev about the rest", async () => {
    const judge = new FakeJudge({ discord: j("Discord", 0.99) });
    const r = await make(judge, { cod: [{ entryId: "app:cod" }] }).resolve("cod and discord");
    expect(judge.calls).toEqual([["discord"]]);
    expect(r.resolutions[0]).toMatchObject({ source: "memory", status: "green", confidence: 1 });
    expect(r.resolutions[0]!.options[0]!.label).toBe("Call of Duty");
  });

  it("opens a website in the profile the item names", async () => {
    const judge = new FakeJudge({ "gmail on school": j("Website: Gmail", 0.95, "school (mvsb.ca)") });
    const [res] = (await make(judge).resolve("gmail on school")).resolutions;
    expect(res!.status).toBe("green");
    expect(res!.options[0]!.targets).toEqual([{ entry: E.gmail, profileDir: "Profile 5" }]);
  });

  it("uses a website's default profile when none is named", async () => {
    const judge = new FakeJudge({ classroom: j("Website: Google Classroom", 0.97) });
    const [res] = (await make(judge).resolve("classroom")).resolutions;
    expect(res!.status).toBe("green");
    expect(res!.options[0]!.targets[0]!.profileDir).toBe("Profile 5");
  });

  it("asks which personal profile when a website has neither", async () => {
    const judge = new FakeJudge({ gmail: j("Website: Gmail", 0.99) });
    const [res] = (await make(judge).resolve("gmail")).resolutions;
    expect(res!.status).toBe("amber");
    expect(res!.options.map((o) => o.targets[0]!.profileDir)).toEqual(["Profile 14", "Profile 2"]);
  });

  describe("learned words", () => {
    const SCHOOL = "mvsb.learn-example.ca";
    const learned = { brightspace: [SCHOOL] };
    const pick = (res: { options: { targets: { entry: { id: string }; profileDir?: string }[] }[] }) =>
      res.options.map((o) => o.targets.map((t) => [t.entry.id, t.profileDir]));

    it("asks Jev only about the learned site's pages, and says which word did it", async () => {
      const judge = new FakeJudge({ "english brightspace": j("Page: Homepage - COURSE-ALPHA-Applied Geometry-Carver", 0.95) });
      const [res] = (await make(judge, {}, learned).resolve("english brightspace")).resolutions;
      expect(judge.options["english brightspace"]).toEqual([E.qrs.label, E.mapleton.label]);
      expect(res!.learned).toEqual([{ word: "brightspace", sites: [SCHOOL] }]);
      expect(res!.status).toBe("green");
      expect(res!.options[0]!.targets).toEqual([{ entry: E.qrs, profileDir: "Profile 5" }]);
    });

    it("offers the site's pages, unsure, when Jev finds none of them fits", async () => {
      const none: ItemJudgement = {
        ranked: [{ label: E.mapleton.label, p: 0.1 }, { label: E.qrs.label, p: 0.05 }],
        matched: false,
        confidence: 0,
        profile: { label: null, confidence: 0 },
      };
      const [res] = (await make(new FakeJudge({ "business brightspace": none }), {}, learned).resolve("business brightspace")).resolutions;
      expect(res!.status).toBe("amber");
      expect(pick(res!)).toEqual([[[E.mapleton.id, "Profile 5"]], [[E.qrs.id, "Profile 5"]]]);
    });

    it("ignores a learned word whose site has no pages any more", async () => {
      const judge = new FakeJudge({ "english brightspace": j("Discord", 0.95) });
      const [res] = (await make(judge, {}, { brightspace: ["gone.example.com"] }).resolve("english brightspace")).resolutions;
      expect(judge.options["english brightspace"]).toHaveLength(Object.keys(E).length);
      expect(res!.learned).toBeUndefined();
    });

    it("filters local matching too when Jev is unavailable", async () => {
      // Unfiltered, "discord" alone would win; the learned word keeps it to the school's pages.
      const [res] = (await make(null, {}, learned).resolve("discord brightspace")).resolutions;
      expect(res!.status).toBe("amber");
      expect(res!.learned).toEqual([{ word: "brightspace", sites: [SCHOOL] }]);
      expect(res!.options.map((o) => o.targets[0]!.entry.id).sort()).toEqual([E.mapleton.id, E.qrs.id].sort());
    });

    it("still asks first when the named profile never visited the page", async () => {
      const judge = new FakeJudge({ "brightspace on lee": j(E.qrs.label, 0.99, "lee") });
      const [res] = (await make(judge, {}, learned).resolve("brightspace on lee")).resolutions;
      expect(res!.status).toBe("amber");
      expect(pick(res!)).toEqual([[[E.qrs.id, "Profile 5"]], [[E.qrs.id, "Profile 14"]]]);
    });
  });

  describe("pages", () => {
    const at = (res: { options: { targets: { entry: { id: string }; profileDir?: string }[] }[] }) =>
      res.options.map((o) => o.targets.map((t) => [t.entry.id, t.profileDir]));

    it("opens a page in the profile it was found in when none is named", async () => {
      const judge = new FakeJudge({ "applied geometry brightspace": j("Page: Homepage - COURSE-ALPHA-Applied Geometry-Carver", 0.95) });
      const [res] = (await make(judge).resolve("applied geometry brightspace")).resolutions;
      expect(res!.status).toBe("green");
      expect(res!.options[0]!.targets).toEqual([{ entry: E.qrs, profileDir: "Profile 5" }]);
    });

    it("opens a page found in several profiles in the named one", async () => {
      const judge = new FakeJudge({ "mapleton dsb on work": j("Page: Homepage - Mapleton DSB", 0.95, "Work (mvsb.ca)") });
      const [res] = (await make(judge).resolve("mapleton dsb on work")).resolutions;
      expect(res!.status).toBe("green");
      expect(res!.options[0]!.targets).toEqual([{ entry: E.mapleton, profileDir: "Profile 18" }]);
    });

    it("asks first when the named profile never visited the page, offering the found profile first", async () => {
      const judge = new FakeJudge({ "applied geometry on lee": j("Page: Homepage - COURSE-ALPHA-Applied Geometry-Carver", 0.99, "lee") });
      const [res] = (await make(judge).resolve("applied geometry on lee")).resolutions;
      expect(res!.status).toBe("amber");
      expect(at(res!)).toEqual([[[E.qrs.id, "Profile 5"]], [[E.qrs.id, "Profile 14"]]]);
    });

    it("gives a page among the alternatives the named profile only if it was found there", async () => {
      const judge = new FakeJudge({
        "work classroom": j("Website: Google Classroom", 0.95, "Work (mvsb.ca)", ["Page: Homepage - Mapleton DSB", "Page: Homepage - COURSE-ALPHA-Applied Geometry-Carver"]),
      });
      const [res] = (await make(judge).resolve("work classroom")).resolutions;
      expect(at(res!)).toEqual([
        [["web:google-classroom", "Profile 18"]],
        [[E.mapleton.id, "Profile 18"]],
        [[E.qrs.id, "Profile 5"]],
      ]);
    });
  });

  it("marks items Jev cannot match as none", async () => {
    const [res] = (await make(new FakeJudge({})).resolve("asdfqwerty")).resolutions;
    expect(res).toMatchObject({ status: "none", options: [] });
  });

  it("ignores labels that are not in the catalog", async () => {
    const judge = new FakeJudge({ x: j("Uninstalled Game", 0.99, null, ["Discord"]) });
    const [res] = (await make(judge).resolve("x")).resolutions;
    expect(res!.options[0]!.label).toBe("Discord");
  });

  it("falls back to fuzzy matching when Jev fails, and says so", async () => {
    const r = await make(failing).resolve("discord");
    expect(r.offline).toBe(true);
    expect(r.resolutions[0]).toMatchObject({ source: "fuzzy", status: "green" });
    expect(r.resolutions[0]!.options[0]!.label).toBe("Discord");
  });

  it("says when it fell back because the Jev budget is spent", async () => {
    const capped: Judge = { judge: async () => { throw new BudgetExceededError("day"); } };
    const r = await make(capped).resolve("discord");
    expect(r).toMatchObject({ offline: true, budgetReached: "day" });
    expect(r.resolutions[0]!.options[0]!.label).toBe("Discord");
    expect((await make(failing).resolve("discord")).budgetReached).toBeNull();
  });

  it("runs on fuzzy matching when there is no API key", async () => {
    const r = await make(null).resolve("rocket");
    expect(r.offline).toBe(true);
    expect(r.resolutions[0]).toMatchObject({ source: "fuzzy", status: "amber" });
    expect(r.resolutions[0]!.options[0]!.label).toBe("Rocket League");
  });

  it("does nothing for empty or separator-only input", async () => {
    const judge = new FakeJudge({});
    expect((await make(judge).resolve(" , and ")).resolutions).toEqual([]);
    expect(judge.calls).toEqual([]);
  });

  it("splits many items into Jev requests of at most 8", async () => {
    const judge = new FakeJudge({});
    const input = Array.from({ length: 10 }, (_, i) => `thing ${i}`).join(", ");
    const r = await make(judge).resolve(input);
    expect(judge.calls.map((c) => c.length)).toEqual([8, 2]);
    expect(r.resolutions).toHaveLength(10);
  });
});
