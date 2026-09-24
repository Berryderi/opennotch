import { describe, expect, it } from "vitest";
import { buildQuestions, chunk, JevJudge, mergeAnswers, PAGE_NOTE, type SystemOneClient } from "../src/core/jev";

const range = (n: number) => Array.from({ length: n }, (_, i) => i);
const answer = (probabilities: Record<string, number>, confidence = 0.9) => {
  const choice = Object.entries(probabilities).sort((a, b) => b[1] - a[1])[0]![0];
  return { type: "choice", choice, probabilities, confidence };
};

describe("chunk", () => {
  it("splits into equal chunks no larger than max", () => {
    expect(chunk(range(263), 250).map((c) => c.length)).toEqual([132, 131]);
    expect(chunk(range(10), 250).map((c) => c.length)).toEqual([10]);
    expect(chunk([], 250)).toEqual([]);
  });
});

describe("buildQuestions", () => {
  it("asks one Choice per item and chunk, with a none option, plus a profile Choice", () => {
    expect(buildQuestions(["rocket league"], [["A", "B"]], ["school (mvsb.ca)"])).toEqual({
      item0_chunk0: {
        type: "choice",
        instructions: { item: "rocket league", question: "Which entry does `item` ask to open?" },
        criteria: { A: null, B: null, none: "Nothing in this list matches `item`" },
      },
      item0_profile: {
        type: "choice",
        instructions: { item: "rocket league", question: "Which Chrome profile or account does `item` ask to use?" },
        criteria: { "school (mvsb.ca)": null, "not specified": "`item` does not name a Chrome profile or account" },
      },
    });
  });
});

describe("buildQuestions with pages", () => {
  it("explains page titles only in the chunks that list pages", () => {
    const q = buildQuestions(["business brightspace"], [["Discord"], ["Page: Homepage - COURSE-BRAVO-Global Business Basics-Dalton"]], []);
    expect(PAGE_NOTE).toMatch(/^Entries named `Page: …`/);
    expect(q.item0_chunk0!.instructions).toStrictEqual({ item: "business brightspace", question: "Which entry does `item` ask to open?" });
    expect(q.item0_chunk1!.instructions).toStrictEqual({ item: "business brightspace", question: "Which entry does `item` ask to open?", pages: PAGE_NOTE });
  });
});

describe("mergeAnswers", () => {
  it("picks the non-none chunk winner and ranks it first", () => {
    const [j] = mergeAnswers(
      {
        item0_chunk0: answer({ none: 0.55, A: 0.44, B: 0.01 }),
        item0_chunk1: answer({ C: 0.4, none: 0.35, D: 0.25 }, 0.3),
        item0_profile: answer({ "school (mvsb.ca)": 0.9, "not specified": 0.1 }),
      },
      1, 2, true,
    );
    expect(j!.matched).toBe(true);
    expect(j!.confidence).toBe(0.3);
    expect(j!.ranked.map((r) => r.label)).toEqual(["C", "A", "D", "B"]);
    expect(j!.profile).toEqual({ label: "school (mvsb.ca)", confidence: 0.9 });
  });

  it("reports no match when every chunk says none", () => {
    const [j] = mergeAnswers({ item0_chunk0: answer({ none: 0.95, A: 0.05 }) }, 1, 1, false);
    expect(j!.matched).toBe(false);
    expect(j!.profile).toEqual({ label: null, confidence: 0 });
  });

  it("treats 'not specified' as no profile", () => {
    const [j] = mergeAnswers(
      { item0_chunk0: answer({ A: 0.9, none: 0.1 }), item0_profile: answer({ "not specified": 0.8, lee: 0.2 }) },
      1, 1, true,
    );
    expect(j!.profile.label).toBeNull();
  });
});

describe("JevJudge", () => {
  it("sends one pinned, time-boxed request and returns merged judgements", async () => {
    const calls: { request: unknown; options: { signal?: AbortSignal; timeout?: number; retry?: { maxRetries: number } } }[] = [];
    const client: SystemOneClient = {
      systemOne: async (request, options) => {
        calls.push({ request, options });
        return { model: "jev-1.13.0", answers: { item0_chunk0: answer({ Claude: 0.97, none: 0.03 }) }, usage: { input_tokens: 321 } };
      },
    };
    const result = await new JevJudge(client).judge("open claude", ["claude"], ["Claude"], []);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.request).toMatchObject({ model: "jev-1.13.0", state: { launcher_request: "open claude" } });
    expect(calls[0]!.options.signal).toBeInstanceOf(AbortSignal);
    expect(calls[0]!.options.timeout).toBe(2000);
    expect(calls[0]!.options.retry).toEqual({ maxRetries: 1 });
    expect(result.items[0]!.ranked[0]).toEqual({ label: "Claude", p: 0.97 });
    expect(result.inputTokens).toBe(321);
    expect(result.model).toBe("jev-1.13.0");
  });

  it("does not call Jev when there is nothing to choose from", async () => {
    const client: SystemOneClient = { systemOne: async () => { throw new Error("should not be called"); } };
    const result = await new JevJudge(client).judge("x", ["x"], [], []);
    expect(result.items).toEqual([{ ranked: [], matched: false, confidence: 0, profile: { label: null, confidence: 0 } }]);
  });
});
