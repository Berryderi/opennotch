import { describe, expect, it } from "vitest";
import { dice, fuzzyRank, fuzzyScore } from "../src/core/fuzzy";

describe("fuzzy", () => {
  it("scores exact names 1, prefixes and whole words 0.85", () => {
    expect(fuzzyScore("discord", "Discord")).toBe(1);
    expect(fuzzyScore("gmail", "Website: Gmail")).toBe(1);
    expect(fuzzyScore("rocket", "Rocket League")).toBe(0.85);
    expect(fuzzyScore("school", "Chrome – school (mvsb.ca)")).toBe(0.85);
  });

  it("uses bigram similarity for typos", () => {
    expect(dice("night", "nacht")).toBe(0.25);
    expect(fuzzyRank("spotfy", ["Steam", "Spotify"])[0]!.label).toBe("Spotify");
  });

  it("scores empty queries 0", () => {
    expect(fuzzyScore("  ", "Discord")).toBe(0);
  });
});
